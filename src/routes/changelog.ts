import type { Hono } from "hono";
import { createEntry, saveEntry } from "../actions.js";
import { flash, forbidden, notFound, redirect, type Answer, type On, type PageHandler, type PageRequest } from "../answers.js";
import { entryValues, posInt } from "../input.js";
import { canModerate, entryFor, isTeam, type Entry, type Post, type Viewer } from "../model.js";
import { series, type Io } from "../ports.js";
import type { Tx } from "../db.js";
import { changelogPage, entryForm, entryPage } from "../views/changelog.js";

const idOf = (req: PageRequest) => posInt(req.param("id"));

export const candidates = (posts: readonly Post[], linked: readonly number[]) =>
  posts.filter((p) => linked.includes(p.id) || (!p.hidden && p.status !== "closed" && p.status !== "shipped")).toSorted((a, b) => Number(linked.includes(b.id)) - Number(linked.includes(a.id)) || b.vote_count - a.vote_count);

const submitted = (req: PageRequest) => req.formAll().then(entryValues);

const staffOnly =
  (next: PageHandler): PageHandler =>
  (io, req) =>
    canModerate(req.v) ? next(io, req) : forbidden();

const loadChangelog = (io: Io, tx: Tx, v: Viewer) =>
  io.store.entries(tx, isTeam(v)).then((entries) =>
    io.store
      .entryPostIds(tx, entries.map((e) => e.id))
      .then((links) =>
        series(() => io.store.settings(tx), () => io.store.postsByIds(tx, [...new Set(links.map((l) => l.post_id))])).then(([s, posts]) => ({ s, entries, links, posts })),
      ),
  );

const changelog: PageHandler = (io, req) =>
  io
    .as(req.v, (tx) => loadChangelog(io, tx, req.v))
    .then(({ s, entries, links, posts }) => {
      const byId = new Map(posts.filter((p) => !p.hidden).map((p) => [p.id, p]));
      const postsFor = (id: number) => links.filter((l) => l.entry_id === id).flatMap((l) => byId.get(l.post_id) ?? []);
      return { title: "Changelog", body: changelogPage(s, req.v, entries, postsFor, flash(req)), section: "changelog" };
    });

const newEntry = staffOnly((io, req) =>
  io.as(req.v, io.store.allPosts).then((posts) => {
    const pre = posInt(req.query("post"));
    const linked = pre ? [pre] : [];
    return { title: "New entry", body: entryForm({ values: { title: "", body: "", label: "new", posts: linked }, candidates: candidates(posts, linked) }), section: "changelog" };
  }),
);

const untitled = (io: Io, req: PageRequest, title: string, values: ReturnType<typeof entryValues>, entry?: Entry): Promise<Answer> =>
  io.as(req.v, io.store.allPosts).then((posts) => ({ title, body: entryForm({ entry, values, candidates: candidates(posts, values.posts), error: "Give it a title." }), status: 400 }));

const addEntry = staffOnly((io, req) =>
  submitted(req).then((values) => {
    if (!values.title) return untitled(io, req, "New entry", values);
    return createEntry(io, req.v, values, values.publish).then((entry) => redirect(values.publish ? `/changelog/${entry.slug}?ok=published` : "/changelog?ok=saved"));
  }),
);

const loadForEditing = (io: Io, tx: Tx, entry: Entry) =>
  series(() => io.store.entryPostIds(tx, [entry.id]), () => io.store.allPosts(tx)).then(([links, posts]) => ({ entry, linked: links.map((l) => l.post_id), posts }));

const editEntry = staffOnly((io, req) =>
  io
    .as(req.v, (tx) => io.store.entryById(tx, idOf(req)).then((entry) => (entry ? loadForEditing(io, tx, entry) : undefined)))
    .then((found) => {
      if (!found) return notFound("entry");
      const { entry, linked, posts } = found;
      return { title: "Edit entry", body: entryForm({ entry, values: { ...entry, posts: linked }, candidates: candidates(posts, linked) }), section: "changelog" };
    }),
);

const updateEntry = staffOnly((io, req) =>
  io
    .system((tx) => io.store.entryById(tx, idOf(req)))
    .then((entry) => {
      if (!entry) return notFound("entry");
      return submitted(req).then((values) => {
        if (!values.title) return untitled(io, req, "Edit entry", values, entry);
        return saveEntry(io, req.v, entry, values, values.publish).then((done) => redirect(`/changelog/${done.entry.slug}?ok=${done.published ? "published" : "saved"}`));
      });
    }),
);

const removeEntry = staffOnly((io, req) => io.system((tx) => io.store.deleteEntry(tx, idOf(req))).then(() => redirect("/changelog?ok=deleted")));

const loadEntry = (io: Io, tx: Tx, v: Viewer, slug: string) =>
  io.store.entryBySlug(tx, slug).then((found) => {
    const entry = entryFor(v, found);
    if (!entry) return undefined;
    return io.store
      .entryPostIds(tx, [entry.id])
      .then((links) => series(() => io.store.settings(tx), () => io.store.postsByIds(tx, links.map((l) => l.post_id))))
      .then(([s, posts]) => ({ s, entry, posts: posts.filter((p) => !p.hidden) }));
  });

const readEntry: PageHandler = (io, req) =>
  io
    .as(req.v, (tx) => loadEntry(io, tx, req.v, req.param("slug") ?? ""))
    .then((found) => {
      if (!found) return notFound("entry");
      return { title: found.entry.title, body: entryPage(found.s, req.v, found.entry, found.posts, flash(req)), section: "changelog" };
    });

export const changelogRoutes = (app: Hono, on: On) => {
  app.get("/changelog", on.page(changelog));
  app.get("/changelog/new", on.page(newEntry));
  app.post("/entries", on.page(addEntry));
  app.get("/changelog/:id/edit", on.page(editEntry));
  app.post("/entries/:id/edit", on.page(updateEntry));
  app.post("/entries/:id/delete", on.page(removeEntry));
  app.get("/changelog/:slug", on.page(readEntry));
};
