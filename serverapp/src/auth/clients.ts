/**
 * Registered public OAuth clients (no client secrets: the apps cannot keep one).
 *   carpathum-desktop  loopback redirect, any port (RFC 8252 §7.3): http://127.0.0.1:<port>/callback or http://[::1]:<port>/callback
 *   carpathum-android  private-use URI scheme (RFC 8252 §7.1): eu.carpathum.android:/oauth/callback
 */
export const SCOPES = ["read", "assess", "watch", "admin"] as const;

export interface Client {
  id: string;
  name: string;
  redirectOk: (uri: string) => boolean;
}

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|\[::1\]):(\d{1,5})\/callback$/;

export const CLIENTS: Record<string, Client> = {
  "carpathum-desktop": {
    id: "carpathum-desktop",
    name: "Carpathum Grid desktop",
    redirectOk: (u) => {
      const m = LOOPBACK.exec(u);
      return Boolean(m) && Number(m?.[2]) >= 1024 && Number(m?.[2]) <= 65535;
    },
  },
  "carpathum-android": {
    id: "carpathum-android",
    name: "Carpathum Grid Android",
    redirectOk: (u) =>
      u === "eu.carpathum.android:/oauth/callback" ||
      u === "eu.carpathum.android.demo:/oauth/callback",
  },
};

/** Scopes a user may receive: from roles, plus explicit extra scopes (e.g. mask_unlisted). */
export function allowedScopes(roles: string[], extra: string[]): Set<string> {
  const s = new Set<string>(["read"]);
  if (roles.some((r) => r === "analyst" || r === "underwriter" || r === "admin")) {
    s.add("assess");
    s.add("watch");
  }
  if (roles.includes("admin")) s.add("admin");
  for (const x of extra) s.add(x);
  return s;
}
