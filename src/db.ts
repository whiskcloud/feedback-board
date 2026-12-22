//purity:shell
import postgres from "postgres";
import { env } from "./whisk.js";

export const sql = postgres(env("DATABASE_URL"), { prepare: false, max: 5, onnotice: () => {}, connect_timeout: 10 });

export type Tx = postgres.TransactionSql;

export type Caller = { audience: "anonymous" | "customer" | "team" | "system"; userId: string };
export const system: Caller = { audience: "system", userId: "" };

export const dbFor = <T>(caller: Caller, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  sql.begin(async (tx) => {
    await tx`select set_config('whisk.audience', ${caller.audience}, true), set_config('whisk.user_id', ${caller.userId}, true)`;
    return fn(tx);
  }) as Promise<T>;

export const asSystem = <T>(fn: (tx: Tx) => Promise<T>) => dbFor(system, fn);
