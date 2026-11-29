/** Typed access to environment variables. Fails loudly on missing required values. */
export function required(name: string): string {
  const v = process.env[name];
  if (v === undefined || v === "") throw new Error(`Missing required environment variable ${name}`);
  return v;
}

export function optional(name: string, fallback = ""): string {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

export type DemoMode = "live" | "record" | "offline";

export function demoMode(): DemoMode {
  const m = optional("DEMO_MODE", "live");
  if (m !== "live" && m !== "record" && m !== "offline") {
    throw new Error(`DEMO_MODE must be live|record|offline, got "${m}"`);
  }
  return m;
}
