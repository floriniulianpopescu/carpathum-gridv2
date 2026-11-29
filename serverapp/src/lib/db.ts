import { SQL } from "bun";
import { required } from "./env";

let instance: SQL | undefined;

/** Shared Postgres connection pool (Bun.sql). */
export function db(): SQL {
  instance ??= new SQL({ url: required("DATABASE_URL"), max: 10 });
  return instance;
}

export async function closeDb(): Promise<void> {
  if (instance) {
    await instance.close();
    instance = undefined;
  }
}
