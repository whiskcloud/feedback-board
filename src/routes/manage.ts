import type { Hono } from "hono";
import { flash, forbidden, redirect, type Answer, type On, type PageHandler, type PageRequest } from "../answers.js";
import { posInt, settingsError, settingsValues, text } from "../input.js";
import { canAdmin, canModerate, displayName, move, uniqueSlug, type Post, type Viewer } from "../model.js";
import { series, type Io } from "../ports.js";
import { categoriesPage, emailsPage, settingsPage, waitingPage, type KeysView } from "../views/manage.js";

const idOf = (req: PageRequest) => posInt(req.param("id"));
const hiddenOnes = (posts: readonly Post[]) => posts.filter((p) => p.hidden);
const waitingCount = (io: Io, v: Viewer) => io.as(v, io.store.allPosts).then((posts) => hiddenOnes(posts).length);

const waiting: PageHandler = (io, req) =>
  io.as(req.v, io.store.allPosts).then((posts) => ({ title: "Manage", body: waitingPage(req.v, hiddenOnes(posts), io.now(), flash(req)), section: "manage" }));

const categories: PageHandler = (io, req) =>
  io
    .as(req.v, (tx) => series(() => io.store.categories(tx), () => io.store.allPosts(tx)))
    .then(([cats, posts]) => {
      const counts = new Map(cats.map((x) => [x.id, posts.filter((p) => p.category_id === x.id).length]));
      return { title: "Categories", body: categoriesPage(req.v, cats, counts, hiddenOnes(posts).length, flash(req)), section: "manage" };
    });

const addCategory: PageHandler = (io, req) =>
  req.form().then((f) => {
    const name = text(f.name, 60);
    const done = redirect("/manage/categories?ok=added");
    if (!name) return done;
    return io
      .system((tx) => io.store.categories(tx).then((cats) => io.store.addCategory(tx, { name, slug: uniqueSlug(name, cats.map((x) => x.slug)) })))
      .then(() => done);
  });

const renameCategory: PageHandler = (io, req) =>
  req.form().then((f) => {
    const name = text(f.name, 60);
    const done = redirect("/manage/categories?ok=saved");
    if (!name) return done;
    return io.system((tx) => io.store.renameCategory(tx, idOf(req), name)).then(() => done);
  });

const moveCategory: PageHandler = (io, req) =>
  req
    .form()
    .then((f) =>
      io.system((tx) =>
        io.store.categories(tx).then((cats) => {
          const swap = move(cats, idOf(req), f.dir === "up");
          if (!swap) return undefined;
          return series(() => io.store.numberCategories(tx, cats), () => io.store.swapCategories(tx, ...swap));
        }),
      ),
    )
    .then(() => redirect("/manage/categories"));

const deleteCategory: PageHandler = (io, req) => io.system((tx) => io.store.deleteCategory(tx, idOf(req))).then(() => redirect("/manage/categories?ok=deleted"));

const adminOnly =
  (next: PageHandler): PageHandler =>
  (io, req) =>
    canAdmin(req.v) ? next(io, req) : forbidden();

const keysView = (io: Io, req: PageRequest, extra: Partial<KeysView> = {}): Promise<KeysView> =>
  io
    .as(req.v, io.store.apiKeys)
    .catch((err: unknown) => (io.log.error({ err: String(err) }, "could not load API keys"), undefined))
    .then((keys) => ({ keys, base: io.publicUrl(), now: io.now(), ...extra }));

const settingsView = (io: Io, req: PageRequest, extra: Partial<KeysView> = {}, status: 200 | 400 = 200): Promise<Answer> =>
  series(
    () => io.as(req.v, io.store.settings),
    () => waitingCount(io, req.v),
    () => keysView(io, req, extra),
  ).then(([s, count, keys]) => ({ title: "Settings", body: settingsPage(req.v, s, count, flash(req), undefined, keys), section: "manage", status }));

const settings = adminOnly((io, req) => settingsView(io, req));

export const keyOwner = (v: Pick<Viewer, "name" | "email">) => (v.email ? `${displayName(v)} <${v.email}>` : displayName(v));

const createKey = adminOnly((io, req) =>
  req.form().then((f) => {
    const label = text(f.label, 80);
    if (!label) return settingsView(io, req, { error: "Give the key a name." }, 400);
    return io.system((tx) => io.store.createKey(tx, label, keyOwner(req.v))).then((newKey) => settingsView(io, req, { newKey }));
  }),
);

const revokeKey = adminOnly((io, req) => io.system((tx) => io.store.revokeKey(tx, idOf(req))).then(() => redirect("/manage/settings?ok=revoked#api")));

const demoKept = redirect("/manage/settings?ok=demo");

const saveSettings = adminOnly((io, req) => {
  if (io.demo) return demoKept;
  return req.form().then((f) =>
    io.as(req.v, io.store.settings).then((old) => {
      const s = settingsValues(f, old);
      const error = settingsError(s);
      if (!error) return io.system((tx) => io.store.saveSettings(tx, s)).then(() => redirect("/manage/settings?ok=saved"));
      return series(
        () => waitingCount(io, req.v),
        () => keysView(io, req),
      ).then(([count, keys]) => ({ title: "Settings", body: settingsPage(req.v, s, count, undefined, error, keys), section: "manage", status: 400 }));
    }),
  );
});

const removeSample = adminOnly((io) => {
  if (io.demo) return demoKept;
  return io.system(io.store.removeSample).then(() => redirect("/?ok=deleted"));
});

const emails: PageHandler = (io, req) =>
  series(
    () => io.as(req.v, io.store.recentEmails),
    () => waitingCount(io, req.v),
  ).then(([sent, count]) => ({ title: "Emails", body: emailsPage(req.v, sent, io.now(), count), section: "manage" }));

const staffGate = (req: PageRequest) => (canModerate(req.v) ? undefined : forbidden());

export const manageRoutes = (app: Hono, on: On) => {
  app.use("/manage/*", on.guard(staffGate));
  app.use("/manage", on.guard(staffGate));
  app.get("/manage", on.page(waiting));
  app.get("/manage/categories", on.page(categories));
  app.post("/manage/categories", on.page(addCategory));
  app.post("/manage/categories/:id", on.page(renameCategory));
  app.post("/manage/categories/:id/move", on.page(moveCategory));
  app.post("/manage/categories/:id/delete", on.page(deleteCategory));
  app.get("/manage/settings", on.page(settings));
  app.post("/manage/settings/keys", on.page(createKey));
  app.post("/manage/settings/keys/:id/revoke", on.page(revokeKey));
  app.post("/manage/settings", on.page(saveSettings));
  app.post("/manage/sample/remove", on.page(removeSample));
  app.get("/manage/emails", on.page(emails));
};
