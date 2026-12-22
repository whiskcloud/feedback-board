import type { Logger } from "pino";
import type { Caller, Tx } from "./db.js";
import type { Viewer } from "./model.js";
import type * as store from "./store.js";

export type Io = {
  readonly store: typeof store;
  readonly system: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  readonly as: <T>(v: Viewer, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  readonly all: <T>(started: readonly PromiseLike<T>[]) => Promise<T[]>;
  readonly now: () => Date;
  readonly demo: boolean;
  readonly publicUrl: () => string;
  readonly log: Pick<Logger, "warn" | "error">;
  readonly whiskApi: <T>(path: string, body?: unknown) => Promise<T>;
  readonly enqueue: (name: string, data: unknown, dedupeKey?: string) => Promise<void>;
  readonly queueAvailable: () => boolean;
  readonly isPreview: () => boolean;
  readonly later: (emailId: number) => void;
};

type Steps<R> = { readonly [K in keyof R]: () => PromiseLike<R[K]> };

export const series = <R extends unknown[]>(...steps: Steps<R>): Promise<R> =>
  (steps as readonly (() => PromiseLike<unknown>)[]).reduce<Promise<unknown[]>>((done, step) => done.then((before) => step().then((next) => [...before, next])), Promise.resolve([])) as Promise<R>;

export const oneByOne = <T, R>(items: readonly T[], run: (item: T) => PromiseLike<R>): Promise<readonly R[]> =>
  items.reduce<Promise<readonly R[]>>((done, item) => done.then((before) => run(item).then((next) => [...before, next])), Promise.resolve([]));
