import type { Hono } from "hono";
import { flash, notFound, redirect, signIn, type Answer, type On, type PageHandler, type PageRequest } from "../answers.js";
import { boardQuery, categoryCounts, filterPosts, isTeam, roadmap, signedIn, similarPosts, sortPosts, statusCounts, statusLabel, canSeePost, type Category, type Entry, type Post, type Viewer } from "../model.js";
import { series, type Io } from "../ports.js";
import { boardPage, mePage, roadmapPage } from "../views/board.js";

const visibleTo = (v: Viewer, posts: readonly Post[]) => posts.filter((p) => canSeePost(v, p));

const boardFor = (io: Io, req: PageRequest, current?: Category): Promise<Answer> => {
  const { v } = req;
  const { sort, status, q } = boardQuery({ sort: req.query("sort"), status: req.query("status"), q: req.query("q") });
  return io
    .as(v, (tx) =>
      series(
        () => io.store.settings(tx),
        () => io.store.categories(tx),
        () => io.store.allPosts(tx),
        () => (signedIn(v) ? io.store.votedIds(tx, v.userId) : Promise.resolve(new Set<number>())),
        (): Promise<Entry[]> => io.store.entries(tx, false).then((all) => all.slice(0, 3)),
      ),
    )
    .then(([s, cats, all, voted, latest]) => {
      const visible = visibleTo(v, all);
      const now = io.now();
      const posts = sortPosts(filterPosts(visible, { category: current?.id, status, q }), sort, now);
      const catCounts = categoryCounts(cats, visible);
      const view = { s, v, posts, voted, cats, catCounts, current, sort, status, q, counts: statusCounts(visible), latest, now, here: req.path, demo: io.demo, flash: flash(req) };
      return { title: current?.name ?? s.board_name, body: boardPage(view), section: "ideas" };
    });
};

const category: PageHandler = (io, req) =>
  io.as(req.v, io.store.categories).then((cats) => {
    const cat = cats.find((x) => x.slug === req.param("slug"));
    return cat ? boardFor(io, req, cat) : notFound("category");
  });

const roadmapView: PageHandler = (io, req) =>
  io
    .as(req.v, (tx) => series(() => io.store.settings(tx), () => io.store.categories(tx), () => io.store.allPosts(tx)))
    .then(([s, cats, posts]) => ({
      title: "Roadmap",
      body: roadmapPage(s, roadmap(visibleTo(req.v, posts), io.now()), new Map(cats.map((x) => [x.id, x]))),
      section: "roadmap",
    }));

const similar: PageHandler = (io, req) =>
  io.as(req.v, io.store.allPosts).then((all) => ({
    json: similarPosts(req.query("q") ?? "", visibleTo(req.v, all)).map((p) => ({ id: p.id, title: p.title, votes: p.vote_count, status: p.status, status_label: statusLabel[p.status] })),
  }));

export const votedByMe = (v: Viewer, all: readonly Post[], votedIds: ReadonlySet<number>) =>
  all.filter((p) => votedIds.has(p.id) && p.author_id !== v.userId && (canSeePost(v, p) || isTeam(v)));

const me: PageHandler = (io, req) => {
  const { v } = req;
  if (!signedIn(v)) return signIn(req.path);
  return io
    .as(v, (tx) =>
      series(
        () => io.store.categories(tx),
        () => io.store.postsByAuthor(tx, v.userId),
        () => io.store.allPosts(tx),
        () => io.store.votedIds(tx, v.userId),
        () => io.store.person(tx, v.userId),
      ),
    )
    .then(([cats, mine, all, votedIds, person]) => {
      const byId = new Map(cats.map((x) => [x.id, x]));
      const body = mePage(v, mine, votedByMe(v, all, votedIds), person?.email_updates ?? true, byId, votedIds, io.now(), io.demo, flash(req));
      return { title: "Your ideas", body, section: "me" };
    });
};

const saveMe: PageHandler = (io, req) =>
  req
    .form()
    .then((f) => io.system((tx) => io.store.setEmailUpdates(tx, req.v.userId, f.email_updates === "1")))
    .then(() => redirect("/me?ok=saved"));

export const boardRoutes = (app: Hono, on: On) => {
  app.get("/", on.page((io, req) => boardFor(io, req)));
  app.get("/b/:slug", on.page(category));
  app.get("/roadmap", on.page(roadmapView));
  app.get("/similar", on.page(similar));
  app.get("/me", on.page(me));
  app.post("/me", on.page(saveMe));
};
