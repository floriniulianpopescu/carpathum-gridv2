/**
 * Desktop sign-in (SPEC desktopapp §3): OAuth 2.1 Authorization Code + PKCE in the user's own browser,
 * loopback redirect on a random port (RFC 8252). Refresh token in the OS keychain, access token in
 * memory only. Sign-out revokes the refresh-token family and wipes the local cache.
 */
import { openUrl } from "@tauri-apps/plugin-opener";
import { getApiBase } from "./config";
import { pkcePair, randomToken } from "./pkce";
import { keychainDelete, keychainGet, keychainSet, oauthListen, oauthWait } from "./tauri";

export const CLIENT_ID = "carpathum-desktop";
const SCOPES = "read assess watch";

let accessToken: string | null = null;
let listeners: (() => void)[] = [];
const notify = () => {
  for (const l of listeners) l();
};
export const subscribe = (fn: () => void) => {
  listeners.push(fn);
  return () => {
    listeners = listeners.filter((l) => l !== fn);
  };
};
export const getAccessToken = () => accessToken;
export const isSignedIn = () => accessToken !== null;
const account = () => `refresh:${getApiBase()}`;

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope: string;
}

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(`${getApiBase()}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...body, client_id: CLIENT_ID }).toString(),
  });
  const j = (await res.json().catch(() => ({}))) as Partial<TokenResponse> & {
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !j.access_token || !j.refresh_token)
    throw new Error(j.error_description ?? j.error ?? `Sign-in failed (HTTP ${res.status})`);
  return j as TokenResponse;
}

async function store(t: TokenResponse) {
  accessToken = t.access_token;
  await keychainSet(account(), t.refresh_token);
  notify();
}

export async function signIn(): Promise<void> {
  const { verifier, challenge } = await pkcePair();
  const state = randomToken(16);
  const port = await oauthListen();
  const redirect = `http://127.0.0.1:${port}/callback`;
  const q = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    scope: SCOPES,
  });
  await openUrl(`${getApiBase()}/oauth/authorize?${q}`);
  const cb = await oauthWait(port);
  if (cb.state !== state)
    throw new Error("Sign-in response did not match this request (state mismatch).");
  await store(
    await tokenRequest({
      grant_type: "authorization_code",
      code: cb.code,
      redirect_uri: redirect,
      code_verifier: verifier,
    }),
  );
}

let refreshing: Promise<string | null> | null = null;
/** Rotate the refresh token (single flight). Returns the new access token, or null when signed out. */
export function refresh(): Promise<string | null> {
  refreshing ??= (async () => {
    try {
      const rt = await keychainGet(account());
      if (!rt) return null;
      const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: rt });
      await store(t);
      return t.access_token;
    } catch {
      accessToken = null;
      await keychainDelete(account()).catch(() => undefined);
      notify();
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** On start: resume the session if the keychain holds a refresh token. */
export const resume = () => refresh();

export async function signOut(onWipe: () => Promise<void>): Promise<void> {
  const rt = await keychainGet(account()).catch(() => null);
  if (rt) {
    await fetch(`${getApiBase()}/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: rt }).toString(),
    }).catch(() => undefined);
  }
  await keychainDelete(account()).catch(() => undefined);
  accessToken = null;
  await onWipe();
  notify();
}
