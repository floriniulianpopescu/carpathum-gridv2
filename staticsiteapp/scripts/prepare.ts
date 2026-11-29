/**
 * Pre-build: self-host the Scalar API reference bundle (no third-party requests) and publish the
 * API contract as JSON next to it. Runs before every build so docs can never drift from the contract.
 */
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

const root = join(import.meta.dir, "..");
const scalar = join(
  dirname(Bun.resolveSync("@scalar/api-reference/package.json", root)),
  "dist",
  "browser",
  "standalone.js",
);
await mkdir(join(root, "public", "vendor", "scalar"), { recursive: true });
await Bun.write(join(root, "public", "vendor", "scalar", "standalone.js"), Bun.file(scalar));
const contract = Bun.YAML.parse(
  await Bun.file(join(root, "..", "serverapp", "openapi.yaml")).text(),
);
await Bun.write(join(root, "public", "openapi.json"), JSON.stringify(contract));
console.log("prepared: scalar bundle + openapi.json");
