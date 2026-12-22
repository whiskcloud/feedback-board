//purity:shell
import type { Context } from "hono";
import { dbFor, type Caller, type Tx } from "./db.js";
import { demo, demoViewer } from "./demo.js";
import { posInt } from "./input.js";
import { anonymous, signedViewer, type Viewer } from "./model.js";
import * as store from "./store.js";
import { layout, type Html, type Section } from "./views/layout.js";
import { message } from "./views/parts.js";
import { identity } from "./whisk.js";

export const viewer = (c: Context): Viewer => signedViewer(identity((n) => c.req.header(n))) ?? demoViewer(c) ?? anonymous;

export const callerOf = (v: Viewer): Caller => ({ audience: v.kind, userId: v.userId });

export const as = <T>(c: Context, fn: (tx: Tx) => Promise<T>) => dbFor(callerOf(viewer(c)), fn);

export const render = async (c: Context, title: string, body: Html, opts: { section?: Section; status?: 200 | 400 | 403 | 404 } = {}) => {
  const s = await as(c, store.settings);
  return c.html(layout({ s, v: viewer(c), demo, title, section: opts.section, body, here: c.req.path }), opts.status ?? 200);
};

export const notFound = (c: Context, what = "page") =>
  render(c, "Not found", message(`No such ${what}`, "It may have been merged, moved or removed.", { href: "/", label: "Back to the board" }), { status: 404 });

export const forbidden = (c: Context) => render(c, "Not allowed", message("That's for the team", "Only staff can do that.", { href: "/", label: "Back to the board" }), { status: 403 });

export const signIn = (c: Context, back = c.req.path) => c.redirect(`/.whisk/login?return=${encodeURIComponent(back)}`);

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
export const flash = (c: Context) => flashes[c.req.query("ok") ?? ""];

export const form = async (c: Context) => (await c.req.parseBody()) as Record<string, string | File | undefined>;
export const idParam = (c: Context, name = "id") => posInt(c.req.param(name));
