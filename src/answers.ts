import type { Context, MiddlewareHandler } from "hono";
import type { Viewer } from "./model.js";
import type { Io } from "./ports.js";
import type { Html, Section } from "./views/layout.js";
import { message } from "./views/parts.js";

type Not<K extends string> = { readonly [k in K]?: undefined };

export type Page = Not<"to" | "json" | "crash"> & { readonly title: string; readonly body: Html; readonly section?: Section; readonly status?: 200 | 400 | 403 | 404 };
export type Answer =
  | Page
  | (Not<"json" | "crash" | "body"> & { readonly to: string; readonly status?: 301 })
  | (Not<"to" | "crash" | "body"> & { readonly json: object; readonly status?: 401 | 404 | 500 })
  | (Not<"to" | "json" | "body"> & { readonly crash: string });

export type PageRequest = {
  readonly v: Viewer;
  readonly method: string;
  readonly path: string;
  readonly url: string;
  readonly accept: string | undefined;
  readonly param: (name: string) => string | undefined;
  readonly query: (name: string) => string | undefined;
  readonly form: () => Promise<Record<string, string | File | undefined>>;
  readonly formAll: () => Promise<Record<string, unknown>>;
};

export type PageHandler = (io: Io, req: PageRequest) => Answer | Promise<Answer>;
export type On = {
  readonly page: (handler: PageHandler) => (c: Context) => Promise<Response>;
  readonly guard: (check: (req: PageRequest) => Answer | undefined) => MiddlewareHandler;
};

const home = { href: "/", label: "Back to the board" };

export const notFound = (what = "page"): Page => ({ title: "Not found", body: message(`No such ${what}`, "It may have been merged, moved or removed.", home), status: 404 });

export const forbidden: () => Page = () => ({ title: "Not allowed", body: message("That's for the team", "Only staff can do that.", home), status: 403 });

export const redirect = (to: string): Answer => ({ to });

export const signIn = (back: string): Answer => redirect(`/.whisk/login?return=${encodeURIComponent(back)}`);

const flashes: Readonly<Record<string, string>> = {
  saved: "Saved.",
  posted: "Thanks! Your idea is on the board.",
  waiting: "Thanks! Your idea will show once the team has looked at it.",
  merged: "Merged.",
  deleted: "Deleted.",
  published: "Published. Voters of the linked ideas are being emailed.",
  added: "Added.",
  voted: "Vote added.",
  demo: "Demo: settings stay as they are.",
  revoked: "Key revoked. Anything using it has stopped working.",
};
export const flash = (req: Pick<PageRequest, "query">) => flashes[req.query("ok") ?? ""];
