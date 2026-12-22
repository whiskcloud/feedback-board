//purity:shell
import { randomBytes } from "node:crypto";
import type { Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { asSystem } from "./db.js";
import { back } from "./input.js";
import { guestViewer, ONE_DAY_SECONDS, type Viewer } from "./model.js";
import { seed } from "./seed.js";
import { wipeDemo } from "./store.js";
import { inngest, log } from "./whisk.js";

export const demo = process.env.DEMO === "1";

const COOKIE = "guest";

export const demoViewer = (c: Context): Viewer | undefined => {
  if (!demo) return undefined;
  return guestViewer(getCookie(c, COOKIE) ?? "");
};

export const demoRoutes = (app: Hono) => {
  if (!demo) return;
  app.post("/demo/start", (c) => {
    setCookie(c, COOKIE, randomBytes(8).toString("hex"), { path: "/", httpOnly: true, secure: true, sameSite: "Lax", maxAge: ONE_DAY_SECONDS });
    return c.redirect(back(c.req.query("return") ?? "/", "/"));
  });
  app.post("/demo/leave", (c) => {
    deleteCookie(c, COOKIE, { path: "/", secure: true });
    return c.redirect("/");
  });
};

export const resetDemo = async () => {
  if (!demo) return { reset: false };
  await asSystem(wipeDemo);
  await seed(new Date());
  log.info("demo data reset");
  return { reset: true };
};

export const demoFunctions = () =>
  demo
    ? [
        inngest.createFunction({ id: "demo-reset", triggers: [{ cron: "0 3 * * *" }] }, async ({ step }) =>
          // doctor: allow W042
          step.run("reset", () => resetDemo()),
        ),
      ]
    : [];
