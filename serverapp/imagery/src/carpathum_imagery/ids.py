"""Prefixed ULIDs, identical format to src/lib/ids.ts."""

import os
import time

ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def ulid(now_ms: int | None = None, random: bytes | None = None) -> str:
    t = int(time.time() * 1000) if now_ms is None else now_ms
    r = os.urandom(10) if random is None else random
    if len(r) != 10:
        raise ValueError("ulid needs 10 random bytes")
    time_part = ""
    for _ in range(10):
        time_part = ALPHABET[t % 32] + time_part
        t //= 32
    bits = int.from_bytes(r, "big")
    rand_part = "".join(ALPHABET[(bits >> (75 - 5 * i)) & 31] for i in range(16))
    return time_part + rand_part


def new_id(prefix: str, now_ms: int | None = None, random: bytes | None = None) -> str:
    return f"{prefix}_{ulid(now_ms, random)}"
