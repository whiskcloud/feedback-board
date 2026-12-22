//purity:shell
import type { Context, Hono, Next } from "hono";
import { asSystem } from "../db.js";
import { demo } from "../demo.js";
import { settingsError, settingsValues, text } from "../input.js";
import { canAdmin, canModerate, displayName, move, uniqueSlug } from "../model.js";
import * as store from "../store.js";
import { categoriesPage, emailsPage, settingsPage, waitingPage, type KeysView } from "../views/manage.js";
import { as, flash, forbidden, form, idParam, render, viewer } from "../web.js";
import { log, publicUrl } from "../whisk.js";

const waitingCount = async (c: Context) => (await as(c, store.allPosts)).filter((p) => p.hidden).length;

export const manageRoutes = (app: Hono) => {
  const staffOnly = async (c: Context, next: Next) => {
    const staff = canModerate(viewer(c));
    return staff ? next() : forbidden(c);
  };
  app.use("/manage/*", staffOnly);
  app.use("/manage", staffOnly);

  app.get("/manage", async (c) => {
    const hidden = (await as(c, store.allPosts)).filter((p) => p.hidden);
    return render(c, "Manage", waitingPage(viewer(c), hidden, new Date(), flash(c)), { section: "manage" });
  });

  app.get("/manage/categories", async (c) => {
    const [cats, posts] = await as(c, async (tx) => [await store.categories(tx), await store.allPosts(tx)] as const);
    const counts = new Map(cats.map((x) => [x.id, posts.filter((p) => p.category_id === x.id).length]));
    return render(c, "Categories", categoriesPage(viewer(c), cats, counts, posts.filter((p) => p.hidden).length, flash(c)), { section: "manage" });
  });

  app.post("/manage/categories", async (c) => {
    const name = text((await form(c)).name, 60);
    if (name) await asSystem(async (tx) => store.addCategory(tx, { name, slug: uniqueSlug(name, (await store.categories(tx)).map((x) => x.slug)) }));
    return c.redirect("/manage/categories?ok=added");
  });

  app.post("/manage/categories/:id", async (c) => {
    const name = text((await form(c)).name, 60);
    if (name) await asSystem((tx) => store.renameCategory(tx, idParam(c), name));
    return c.redirect("/manage/categories?ok=saved");
  });

  app.post("/manage/categories/:id/move", async (c) => {
    const up = (await form(c)).dir === "up";
    await asSystem(async (tx) => {
      const cats = await store.categories(tx);
      const swap = move(cats, idParam(c), up);
      if (swap) {
        await Promise.all(cats.map((x, n) => tx`update categories set position = ${n} where id = ${x.id}`));
        await store.swapCategories(tx, ...swap);
      }
    });
    return c.redirect("/manage/categories");
  });

  app.post("/manage/categories/:id/delete", async (c) => {
    await asSystem((tx) => store.deleteCategory(tx, idParam(c)));
    return c.redirect("/manage/categories?ok=deleted");
  });

  const keysView = async (c: Context, extra: Partial<KeysView> = {}): Promise<KeysView> => ({
    keys: await as(c, store.apiKeys).catch((err) => (log.error({ err: String(err) }, "could not load API keys"), undefined)),
    base: publicUrl(),
    now: new Date(),
    ...extra,
  });

  const settingsView = async (c: Context, extra: Partial<KeysView> = {}, status: 200 | 400 = 200) =>
    render(c, "Settings", settingsPage(viewer(c), await as(c, store.settings), await waitingCount(c), flash(c), undefined, await keysView(c, extra)), { section: "manage", status });

  app.get("/manage/settings", async (c) => {
    const admin = canAdmin(viewer(c));
    if (!admin) return forbidden(c);
    return settingsView(c);
  });

  app.post("/manage/settings/keys", async (c) => {
    const v = viewer(c);
    const admin = canAdmin(v);
    if (!admin) return forbidden(c);
    const label = text((await form(c)).label, 80);
    if (!label) return settingsView(c, { error: "Give the key a name." }, 400);
    const key = await asSystem((tx) => store.createKey(tx, label, v.email ? `${displayName(v)} <${v.email}>` : displayName(v)));
    return settingsView(c, { newKey: key });
  });

  app.post("/manage/settings/keys/:id/revoke", async (c) => {
    const admin = canAdmin(viewer(c));
    if (!admin) return forbidden(c);
    await asSystem((tx) => store.revokeKey(tx, idParam(c)));
    return c.redirect("/manage/settings?ok=revoked#api");
  });

  app.post("/manage/settings", async (c) => {
    const v = viewer(c);
    const admin = canAdmin(v);
    if (!admin) return forbidden(c);
    if (demo) return c.redirect("/manage/settings?ok=demo");
    const f = await form(c);
    const old = await as(c, store.settings);
    const s = settingsValues(f, old);
    const error = settingsError(s);
    if (error) return render(c, "Settings", settingsPage(v, s, await waitingCount(c), undefined, error, await keysView(c)), { section: "manage", status: 400 });
    await asSystem((tx) => store.saveSettings(tx, s));
    return c.redirect("/manage/settings?ok=saved");
  });

  app.post("/manage/sample/remove", async (c) => {
    const admin = canAdmin(viewer(c));
    if (!admin) return forbidden(c);
    if (demo) return c.redirect("/manage/settings?ok=demo");
    await asSystem(store.removeSample);
    return c.redirect("/?ok=deleted");
  });

  app.get("/manage/emails", async (c) => {
    const emails = await as(c, store.recentEmails);
    return render(c, "Emails", emailsPage(viewer(c), emails, new Date(), await waitingCount(c)), { section: "manage" });
  });

};
