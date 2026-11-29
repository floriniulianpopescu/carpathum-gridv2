/** Shared contract validator: response body vs the schema openapi.yaml declares for (path, method, status). */
import { expect } from "bun:test";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";

// biome-ignore lint/suspicious/noExplicitAny: the OpenAPI document is untyped JSON
type OasDoc = Record<string, any>;
export const doc = Bun.YAML.parse(
  await Bun.file(new URL("../openapi.yaml", import.meta.url)).text(),
) as OasDoc;
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema(doc, "oas");
const esc = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");

export function expectContract(pathTemplate: string, method: string, res: Response, body: unknown) {
  const op = doc.paths[pathTemplate]?.[method.toLowerCase()];
  if (!op) throw new Error(`no operation ${method} ${pathTemplate} in the contract`);
  let resp = op.responses[String(res.status)];
  if (!resp)
    throw new Error(
      `${method} ${pathTemplate}: status ${res.status} is not in the contract (${Object.keys(op.responses).join(", ")})`,
    );
  let base = `oas#/paths/${esc(pathTemplate)}/${method.toLowerCase()}/responses/${res.status}`;
  if (resp.$ref) {
    base = `oas${resp.$ref}`;
    resp = doc.components.responses[resp.$ref.split("/").pop()];
  }
  if (!resp.content) return;
  const ct = (res.headers.get("content-type") ?? "").split(";")[0] as string;
  expect(Object.keys(resp.content)).toContain(ct);
  const validate = ajv.compile({ $ref: `${base}/content/${esc(ct)}/schema` });
  if (!validate(body))
    throw new Error(
      `${method} ${pathTemplate} ${res.status} violates the contract:\n${JSON.stringify(validate.errors?.slice(0, 5), null, 1)}`,
    );
}
