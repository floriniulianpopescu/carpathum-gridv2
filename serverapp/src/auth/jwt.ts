/**
 * Access tokens: compact JWS with EdDSA (Ed25519), 15 minutes (SPEC §9). Separate key from report
 * signing (JWT_SIGNING_KEY, JWT_KEY_ID). Verification checks alg, kid, signature, iss, aud, exp, nbf.
 */
import { createPrivateKey, createPublicKey, randomBytes, sign, verify } from "node:crypto";
import { required } from "../lib/env";

export const ISSUER = "carpathum-grid";
export const AUDIENCE = "carpathum-api";
export const ACCESS_TTL_S = 15 * 60;

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

export interface AccessClaims {
  iss: string;
  aud: string;
  sub: string; // user id
  org: string;
  roles: string[];
  scope: string;
  client_id: string;
  iat: number;
  nbf: number;
  exp: number;
  jti: string;
}

let priv: ReturnType<typeof createPrivateKey> | null = null;
let pub: ReturnType<typeof createPublicKey> | null = null;
function keys() {
  if (!priv || !pub) {
    priv = createPrivateKey({
      key: Buffer.from(required("JWT_SIGNING_KEY"), "base64"),
      format: "der",
      type: "pkcs8",
    });
    pub = createPublicKey(priv);
  }
  return { priv, pub, kid: required("JWT_KEY_ID") };
}

export function issueAccessToken(
  c: Omit<AccessClaims, "iss" | "aud" | "iat" | "nbf" | "exp" | "jti">,
  now = Date.now(),
): { token: string; expiresIn: number } {
  const { priv: k, kid } = keys();
  const iat = Math.floor(now / 1000);
  const claims: AccessClaims = {
    ...c,
    iss: ISSUER,
    aud: AUDIENCE,
    iat,
    nbf: iat,
    exp: iat + ACCESS_TTL_S,
    jti: randomBytes(12).toString("base64url"),
  };
  const head = b64({ alg: "EdDSA", typ: "at+jwt", kid });
  const body = b64(claims);
  const sig = sign(null, Buffer.from(`${head}.${body}`), k).toString("base64url");
  return { token: `${head}.${body}.${sig}`, expiresIn: ACCESS_TTL_S };
}

export function looksLikeJwt(t: string): boolean {
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(t);
}

/** Returns the claims, or null for any invalid token (never throws on attacker input). */
export function verifyAccessToken(token: string, now = Date.now()): AccessClaims | null {
  try {
    const [h, p, s] = token.split(".");
    if (!h || !p || !s) return null;
    const head = JSON.parse(Buffer.from(h, "base64url").toString()) as {
      alg?: string;
      kid?: string;
    };
    const { pub: k, kid } = keys();
    if (head.alg !== "EdDSA" || head.kid !== kid) return null; // no alg confusion, no unknown keys
    if (!verify(null, Buffer.from(`${h}.${p}`), k, Buffer.from(s, "base64url"))) return null;
    const c = JSON.parse(Buffer.from(p, "base64url").toString()) as AccessClaims;
    const t = Math.floor(now / 1000);
    if (
      c.iss !== ISSUER ||
      c.aud !== AUDIENCE ||
      typeof c.exp !== "number" ||
      c.exp <= t ||
      c.nbf > t + 30
    )
      return null;
    return c;
  } catch {
    return null;
  }
}
