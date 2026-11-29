import type { SQL } from "bun";
import type { Principal } from "./auth";

export type AppEnv = { Variables: { principal: Principal; requestId: string } };
export interface Deps {
  sql: SQL;
  mode: "live" | "record" | "offline";
  contractVersion: string;
}
