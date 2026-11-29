import { expect, test } from "bun:test";
import { ID_PATTERN, newId, ulid } from "../src/lib/ids";

test("ulid is 26 Crockford chars and time-sortable", () => {
  const a = ulid(1_700_000_000_000);
  const b = ulid(1_700_000_000_001);
  expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  expect(a.slice(0, 10) < b.slice(0, 10)).toBe(true);
});

test("deterministic with fixed time and randomness (demo seeds)", () => {
  const r = new Uint8Array(10);
  expect(newId("vsl", 0, r)).toBe("vsl_00000000000000000000000000");
  expect(newId("asm", 1_700_000_000_000, r)).toMatch(ID_PATTERN);
});
