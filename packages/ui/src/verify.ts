/**
 * In-browser report verification (staticsiteapp /verify/): RFC 8785 canonical JSON → SHA-256, PDF
 * bytes → SHA-256, Ed25519 signature over "<json_sha256>.<pdf_sha256>" checked against the published
 * JWKS with WebCrypto. Same algorithm as the server (serverapp/src/lib/canonical.ts, report/sign.ts).
 */
export function canonical(x: unknown): string {
  if (x === null || typeof x !== "object") return JSON.stringify(x);
  if (Array.isArray(x))
    return `[${x.map((v) => (v === undefined ? "null" : canonical(v))).join(",")}]`;
  const o = x as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(",")}}`;
}

const hex = (b: ArrayBuffer) =>
  Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
export const sha256Hex = async (data: Uint8Array<ArrayBuffer> | string) =>
  hex(
    await crypto.subtle.digest(
      "SHA-256",
      typeof data === "string" ? new TextEncoder().encode(data) : data,
    ),
  );

function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const b = atob(
    s
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(s.length / 4) * 4, "="),
  );
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

export interface VerifyInput {
  reportJsonText: string;
  pdf: Uint8Array<ArrayBuffer>;
  signature: string;
  keyId: string;
  jwks: { keys: { kid: string; x: string; crv: string }[] };
}

export interface VerifyResult {
  valid: boolean;
  checks: { name: string; ok: boolean; detail: string }[];
  jsonSha: string;
  pdfSha: string;
}

export async function verifyReport(i: VerifyInput): Promise<VerifyResult> {
  let doc: unknown;
  try {
    doc = JSON.parse(i.reportJsonText);
  } catch {
    return {
      valid: false,
      checks: [{ name: "json", ok: false, detail: "The report JSON is not valid JSON." }],
      jsonSha: "",
      pdfSha: "",
    };
  }
  const jsonSha = await sha256Hex(canonical(doc));
  const pdfSha = await sha256Hex(i.pdf);
  const key = i.jwks.keys.find((k) => k.kid === i.keyId && k.crv === "Ed25519");
  const checks = [
    {
      name: "key_known",
      ok: Boolean(key),
      detail: key
        ? `Published key ${i.keyId}`
        : `Key ${i.keyId} is not among the published signing keys.`,
    },
  ];
  let sigOk = false;
  if (key) {
    try {
      const k = await crypto.subtle.importKey(
        "jwk",
        { kty: "OKP", crv: "Ed25519", x: key.x },
        { name: "Ed25519" },
        false,
        ["verify"],
      );
      sigOk = await crypto.subtle.verify(
        { name: "Ed25519" },
        k,
        fromB64url(i.signature),
        new TextEncoder().encode(`${jsonSha}.${pdfSha}`),
      );
    } catch (e) {
      checks.push({
        name: "webcrypto",
        ok: false,
        detail: `This browser cannot verify Ed25519 signatures (${(e as Error).message}).`,
      });
    }
  }
  checks.push({
    name: "signature",
    ok: sigOk,
    detail: sigOk
      ? "The signature matches this JSON and this PDF."
      : "The signature does not match these files: one of them differs from what was signed.",
  });
  return { valid: checks.every((c) => c.ok), checks, jsonSha, pdfSha };
}
