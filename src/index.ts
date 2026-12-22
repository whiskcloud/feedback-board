//purity:shell
import { serve as nodeServe } from "@hono/node-server";
import { Hono } from "hono";
import { readFile } from "node:fs/promises";
import { serve as inngestServe } from "inngest/hono";
import { api } from "./api.js";
import { sql } from "./db.js";
import { demoRoutes } from "./demo.js";
import { functions } from "./functions.js";
import { fontName } from "./input.js";
import { crashed, missing, refOf, signInGate, stopGraceMs } from "./requestRules.js";
import { boardRoutes } from "./routes/board.js";
import { changelogRoutes } from "./routes/changelog.js";
import { ideaRoutes } from "./routes/ideas.js";
import { manageRoutes } from "./routes/manage.js";
import { crashPage } from "./views/crash.js";
import { js } from "./views/scripts.js";
import { css } from "./views/styles.js";
import { on, send } from "./web.js";
import { env, inngest, log } from "./whisk.js";
import { identity } from "./whiskRules.js";

const app = new Hono();

app.use("*", async (c, next) => {
  const started = Date.now();
  await next();
  const id = identity((n) => c.req.header(n));
  log.info({ request_id: id.requestId, method: c.req.method, path: c.req.path, status: c.res.status, audience: id.audience, ms: Date.now() - started }, "request");
});

app.get("/health", async (c) => {
  try {
    await sql`select 1`;
    return c.json({ ok: true });
  } catch (err) {
    return c.json({ ok: false, error: String(err) }, 503);
  }
});

app.get("/assets/app.css", (c) => c.body(css, 200, { "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=3600" }));
app.get("/assets/app.js", (c) => c.body(js, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=3600" }));

app.get("/fonts/:file", async (c) => {
  const file = fontName(c.req.param("file"));
  const data = file ? await readFile(`public/fonts/${file}`).catch(() => undefined) : undefined;
  return data ? c.body(new Uint8Array(data), 200, { "content-type": "font/woff2", "cache-control": "public, max-age=31536000, immutable" }) : c.notFound();
});

const inngestHandler = inngestServe({ client: inngest, functions });
app.on(["GET", "POST", "PUT"], "/.whisk/inngest", (c) => inngestHandler(c));

app.route("/api/v1", api);

demoRoutes(app);

app.use("*", on.guard(signInGate));

boardRoutes(app, on);
ideaRoutes(app, on);
changelogRoutes(app, on);
manageRoutes(app, on);

app.notFound((c) => send(c, missing(c.req.path)));

app.onError((err, c) => {
  const ref = refOf(identity((n) => c.req.header(n)).requestId);
  log.error({ request_id: ref, err: err.message, stack: err.stack }, "unhandled error");
  return send(c, crashed(c.req.path, ref));
});

const server = nodeServe({ fetch: app.fetch, port: Number(env("PORT", "8080")), hostname: "0.0.0.0" }, (info) => log.info({ port: info.port }, "listening"));

const shutdown = () => {
  log.info("shutting down");
  server.close(async () => {
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
  setTimeout(() => process.exit(1), stopGraceMs(process.env.WHISK_STOP_GRACE)).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
