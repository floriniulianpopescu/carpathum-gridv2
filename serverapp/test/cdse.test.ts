import { expect, test } from "bun:test";
import { processRequest, processTimeWindow, tileAoi } from "../src/ingest/cdse";

test("time window keeps this slice and excludes the next one", () => {
  const { from, to } = processTimeWindow(
    "2026-11-26T16:35:57.578974Z",
    "2026-11-26T16:36:22.577591Z",
  );
  expect(from).toBe("2026-11-26T16:35:56.578Z");
  expect(to).toBe("2026-11-26T16:36:21.577Z");
  // this slice's millisecond start is inside; the next slice's start is outside
  expect("2026-11-26T16:35:57.578Z" >= from && "2026-11-26T16:35:57.578Z" < to).toBe(true);
  expect("2026-11-26T16:36:22.577Z" < to).toBe(false);
});

test("tiles stay within the Process API pixel limit at 10 m and cover the AOI", () => {
  const tiles = tileAoi([14.7, 54.3, 16.5, 56.2]);
  expect(tiles).toHaveLength(104);
  for (const t of tiles) {
    expect(t.width).toBeLessThanOrEqual(2500);
    expect(t.height).toBeLessThanOrEqual(2500);
  }
  expect(Math.max(...tiles.map((t) => t.bbox[2]))).toBeCloseTo(16.5, 6);
  expect(Math.max(...tiles.map((t) => t.bbox[3]))).toBeCloseTo(56.2, 6);
});

test("request body is deterministic (stable cache key) and has no credentials", () => {
  const [t] = tileAoi([14.7, 54.3, 15.0, 54.5]);
  if (!t) throw new Error("no tile");
  const a = processRequest(t, "2026-11-26T16:35:56.578Z", "2026-11-26T16:36:21.577Z");
  expect(a).toBe(processRequest(t, "2026-11-26T16:35:56.578Z", "2026-11-26T16:36:21.577Z"));
  expect(a).not.toMatch(/secret|token|Bearer/i);
});
