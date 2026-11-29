/** Prefixed ULIDs (Crockford base32), e.g. vsl_01J…  IDs are opaque to clients. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export type IdPrefix =
  | "vsl"
  | "asm"
  | "rpt"
  | "scn"
  | "det"
  | "evd"
  | "anm"
  | "wl"
  | "whk"
  | "evt"
  | "job"
  | "usr";

function encodeTime(ms: number): string {
  let out = "";
  let t = ms;
  for (let i = 0; i < 10; i++) {
    out = ALPHABET[t % 32] + out;
    t = Math.floor(t / 32);
  }
  return out;
}

function encodeRandom(bytes: Uint8Array): string {
  // 16 chars × 5 bits = 80 bits from 10 random bytes
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
}

export function ulid(
  nowMs: number = Date.now(),
  random: Uint8Array = crypto.getRandomValues(new Uint8Array(10)),
): string {
  if (random.length !== 10) throw new Error("ulid needs 10 random bytes");
  return encodeTime(nowMs) + encodeRandom(random);
}

export function newId(prefix: IdPrefix, nowMs?: number, random?: Uint8Array): string {
  return `${prefix}_${ulid(nowMs, random)}`;
}

export const ID_PATTERN = /^[a-z]{2,3}_[0-9A-HJKMNP-TV-Z]{26}$/;
