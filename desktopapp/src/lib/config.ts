/** Per-install settings (not secrets). Browser storage can throw or be empty: always guarded. */
const KEY = "cg.apiBase";
export const DEFAULT_API_BASE =
  (import.meta.env.VITE_DEFAULT_API_BASE as string | undefined) ?? "http://127.0.0.1:8080";

export function getApiBase(): string {
  try {
    return localStorage.getItem(KEY) || DEFAULT_API_BASE;
  } catch {
    return DEFAULT_API_BASE;
  }
}

export function setApiBase(url: string): void {
  const u = new URL(url); // throws on garbage
  if (u.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) {
    throw new Error("Use https:// for remote servers (http is allowed only for this machine).");
  }
  try {
    localStorage.setItem(KEY, u.origin);
  } catch {
    /* settings are best-effort */
  }
}
