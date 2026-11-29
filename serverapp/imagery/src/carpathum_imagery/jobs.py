"""Postgres job bus shared with the TS worker (SPEC §2, Q4).

A job is claimed with FOR UPDATE SKIP LOCKED, so several workers never take the same
job. Failures retry with exponential backoff (30 s · 2^attempt, capped at 1 h) until
max_attempts, then the job is 'failed'.
"""

from __future__ import annotations

import json
import os
import socket
import traceback
from collections.abc import Callable

import psycopg

WORKER_ID = f"imagery@{socket.gethostname()}:{os.getpid()}"

CLAIM = """
UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_by = %(worker)s, locked_at = now()
WHERE id = (
  SELECT id FROM jobs
  WHERE status = 'queued' AND kind = ANY(%(kinds)s) AND run_after <= now()
  ORDER BY run_after, created_at
  FOR UPDATE SKIP LOCKED
  LIMIT 1
)
RETURNING id, kind, payload, attempts, max_attempts
"""


def claim(conn: psycopg.Connection, kinds: list[str]) -> tuple[str, str, dict, int, int] | None:
    row = conn.execute(CLAIM, {"worker": WORKER_ID, "kinds": kinds}).fetchone()
    return None if row is None else (row[0], row[1], row[2], row[3], row[4])


def complete(conn: psycopg.Connection, job_id: str, result: dict) -> None:
    conn.execute(
        "UPDATE jobs SET status='done', result=%s, finished_at=now(), locked_by=NULL WHERE id=%s",
        (json.dumps(result, default=str), job_id),
    )


def fail(
    conn: psycopg.Connection, job_id: str, attempts: int, max_attempts: int, error: str
) -> None:
    if attempts >= max_attempts:
        conn.execute(
            "UPDATE jobs SET status='failed', error=%s, finished_at=now(), locked_by=NULL WHERE id=%s",
            (error[:4000], job_id),
        )
    else:
        delay = min(3600, 30 * 2**attempts)
        conn.execute(
            """UPDATE jobs SET status='queued', error=%s, locked_by=NULL,
                      run_after = now() + make_interval(secs => %s) WHERE id=%s""",
            (error[:4000], delay, job_id),
        )


def run_one(conn: psycopg.Connection, handlers: dict[str, Callable[[dict], dict]]) -> bool:
    """Claim and run one job. Returns False when the queue is empty."""
    job = claim(conn, list(handlers))
    if job is None:
        return False
    job_id, kind, payload, attempts, max_attempts = job
    try:
        complete(conn, job_id, handlers[kind](payload))
    except Exception:
        fail(conn, job_id, attempts, max_attempts, traceback.format_exc())
    return True
