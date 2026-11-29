/** Thin wrappers around the Rust commands (src-tauri/src/lib.rs). */
import { invoke, isTauri } from "@tauri-apps/api/core";

export const inTauri = () => isTauri();

export const oauthListen = () => invoke<number>("oauth_listen");
export const oauthWait = (port: number) =>
  invoke<{ code: string; state: string }>("oauth_wait", { port });

/** Refresh token in the OS keychain (Secret Service / Credential Manager / Keychain). */
export const keychainGet = (account: string) => invoke<string | null>("keychain_get", { account });
export const keychainSet = (account: string, secret: string) =>
  invoke<void>("keychain_set", { account, secret });
export const keychainDelete = (account: string) => invoke<void>("keychain_delete", { account });
