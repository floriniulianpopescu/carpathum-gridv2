/**
 * Canonical JSON for hashing and signing (RFC 8785 JCS for our data: object keys sorted by UTF-16
 * code units, no whitespace, ECMAScript number formatting, undefined members dropped).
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

export const sha256Hex = (data: string | Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(data).digest("hex");
