"""Integration test for the job bus. Needs DATABASE_URL (skipped otherwise)."""

import json
import os

import psycopg
import pytest

from carpathum_imagery import jobs
from carpathum_imagery.ids import new_id

pytestmark = pytest.mark.skipif(not os.environ.get("DATABASE_URL"), reason="needs DATABASE_URL")


@pytest.fixture
def conn():
    with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True) as c:
        yield c


def enqueue(conn, kind, payload, max_attempts=8):
    jid = new_id("job")
    conn.execute(
        "INSERT INTO jobs (id, kind, payload, max_attempts) VALUES (%s, %s, %s, %s)",
        (jid, kind, json.dumps(payload), max_attempts),
    )
    return jid


def status(conn, jid):
    return conn.execute(
        "SELECT status, attempts, run_after > now(), error IS NOT NULL FROM jobs WHERE id=%s",
        (jid,),
    ).fetchone()


def test_failure_is_requeued_with_backoff_then_failed(conn):
    kind = f"test.fail.{new_id('job')}"
    jid = enqueue(conn, kind, {}, max_attempts=2)

    def boom(_payload):
        raise RuntimeError("boom")

    assert jobs.run_one(conn, {kind: boom})
    st, attempts, delayed, has_error = status(conn, jid)
    assert (st, attempts, delayed, has_error) == ("queued", 1, True, True)
    # Not claimable until run_after passes.
    assert not jobs.run_one(conn, {kind: boom})
    conn.execute("UPDATE jobs SET run_after = now() WHERE id=%s", (jid,))
    assert jobs.run_one(conn, {kind: boom})
    assert status(conn, jid)[:2] == ("failed", 2)


def test_success_stores_result(conn):
    kind = f"test.ok.{new_id('job')}"
    jid = enqueue(conn, kind, {"x": 1})
    assert jobs.run_one(conn, {kind: lambda p: {"echo": p["x"]}})
    row = conn.execute("SELECT status, result FROM jobs WHERE id=%s", (jid,)).fetchone()
    assert row == ("done", {"echo": 1})
