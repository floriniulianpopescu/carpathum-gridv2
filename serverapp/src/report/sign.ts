/**
 * Report signing (Q14): Ed25519 over "<json_sha256>.<pdf_sha256>". The private key comes from the
 * environment (SIGNING_KEY_ED25519, PKCS#8 base64); public keys are published as a JWKS.
 */
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import type { SQL } from "bun";
import { required } from "../lib/env";

export const signedMessage = (jsonSha: string, pdfSha: string) => `${jsonSha}.${pdfSha}`;

export function signReport(jsonSha: string, pdfSha: string): { signature: string; kid: string } {
  const key = createPrivateKey({
    key: Buffer.from(required("SIGNING_KEY_ED25519"), "base64"),
    format: "der",
    type: "pkcs8",
  });
  const signature = sign(null, Buffer.from(signedMessage(jsonSha, pdfSha)), key).toString(
    "base64url",
  );
  return { signature, kid: required("SIGNING_KEY_ID") };
}

export function verifySignature(
  publicX: string,
  jsonSha: string,
  pdfSha: string,
  signature: string,
): boolean {
  try {
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicX }, format: "jwk" });
    return verify(
      null,
      Buffer.from(signedMessage(jsonSha, pdfSha)),
      key,
      Buffer.from(signature, "base64url"),
    );
  } catch {
    return false;
  }
}

export async function jwks(sql: SQL) {
  const rows =
    await sql`SELECT kid, public_x, not_after FROM signing_keys WHERE revoked_at IS NULL ORDER BY created_at`;
  return {
    keys: rows.map((r: { kid: string; public_x: string; not_after: Date | null }) => ({
      kty: "OKP",
      crv: "Ed25519",
      x: r.public_x,
      kid: r.kid,
      use: "sig",
      not_after: r.not_after ? new Date(r.not_after).toISOString() : null,
    })),
  };
}
