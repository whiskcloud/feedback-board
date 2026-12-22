//purity:shell
import type { Context, MiddlewareHandler } from "hono";
import type { Answer, On, Page, PageRequest } from "./answers.js";
import { demo, demoViewer } from "./demo.js";
import { io } from "./io.js";
import { anonymous, signedViewer, type Viewer } from "./model.js";
import * as store from "./store.js";
import { crashPage } from "./views/crash.js";
import { layout } from "./views/layout.js";
import { identity } from "./whiskRules.js";

export const viewer = (c: Context): Viewer => signedViewer(identity((n) => c.req.header(n))) ?? demoViewer(c) ?? anonymous;

const page = async (c: Context, answer: Page) => {
  const s = await io.as(viewer(c), store.settings);
  return c.html(layout({ s, v: viewer(c), demo, title: answer.title, section: answer.section, body: answer.body, here: c.req.path }), answer.status ?? 200);
};

export const send = async (c: Context, answer: Answer) => {
  if (answer.body) return page(c, answer);
  if (answer.to) return c.redirect(answer.to, answer.status);
  if (answer.json) return c.json(answer.json, answer.status);
  return c.html(crashPage(answer.crash ?? ""), 500);
};

const requestOf = (c: Context): PageRequest => ({
  v: viewer(c),
  method: c.req.method,
  path: c.req.path,
  url: c.req.url,
  accept: c.req.header("accept"),
  param: (name) => c.req.param(name),
  query: (name) => c.req.query(name),
  form: async () => (await c.req.parseBody()) as Record<string, string | File | undefined>,
  formAll: () => c.req.parseBody({ all: true }),
});

const guard =
  (check: (req: PageRequest) => Answer | undefined): MiddlewareHandler =>
  async (c, next) => {
    const answer = check(requestOf(c));
    if (answer) return send(c, answer);
    await next();
  };

export const on: On = { page: (handler) => async (c) => send(c, await handler(io, requestOf(c))), guard };
