/**
 * The site renders a snapshot of API responses (scripts/snapshot.ts). This checks every snapshot
 * file still matches the contract the server is tested against, so a contract change that the
 * site would render wrongly fails here, not in a visitor's browser. Runs under Bun (the shared
 * validator reads YAML with Bun), via `bun run test`.
 */
import { describe, test } from "bun:test";
import { expectContract } from "../../serverapp/test/contract";

const data = (p: string) => Bun.file(new URL(`../src/data/${p}`, import.meta.url)).json();
const res = (ct = "application/json") =>
  new Response(null, { status: 200, headers: { "content-type": ct } });
const ok = res();
const geo = res("application/geo+json");
const check = async (path: string, file: string, r = ok) =>
  expectContract(path, "GET", r, await data(file));

describe("site snapshot matches the API contract", () => {
  test("demo scenario", () => check("/v1/demo/scenario", "demo/scenario.json"));
  test("demo assessments", async () => {
    const all = (await data("demo/assessments.json")) as Record<string, unknown>;
    for (const a of Object.values(all))
      expectContract("/v1/demo/assessments/{assessmentId}", "GET", ok, a);
  });
  test("scene detections", () =>
    check("/v1/scenes/{sceneId}/detections", "demo/detections.json", geo));
  test("interference cells (pass)", () =>
    check("/v1/interference/cells", "demo/cells-pass.json", geo));
  test("interference cells (case A)", () =>
    check("/v1/interference/cells", "demo/cells-case-a.json", geo));
  test("signing keys", () => check("/v1/signing-keys", "signing-keys.json"));
  test("sources", () => check("/v1/sources", "sources.json"));
  test("sample report JSON", async () => {
    const report = await Bun.file(
      new URL("../public/demo/sample-report.json", import.meta.url),
    ).json();
    expectContract("/v1/reports/{reportId}", "GET", ok, report);
  });
});
