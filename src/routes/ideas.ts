import type { Hono } from "hono";
import { addComment, changeStatus, merge, postIdea, remember, voteFor } from "../actions.js";
import { flash, forbidden, notFound, redirect, signIn, type Answer, type On, type PageHandler, type PageRequest } from "../answers.js";
import type { Tx } from "../db.js";
import { postPath } from "../emails.js";
import { back, emailAddress, ideaValues, knownCategory, mergeTarget, posInt, text, titleError, wantsJson } from "../input.js";
import { canComment, canDeleteComment, canEditPost, canModerate, canPost, canSeeComment, canSeePost, canVote, isStatus, seenBy, type Category, type Comment, type Entry, type Post, type Viewer } from "../model.js";
import { series, type Io } from "../ports.js";
import type { Voter } from "../store.js";
import { ideaForm, ideaPage } from "../views/idea.js";

const idOf = (req: PageRequest) => posInt(req.param("id"));

type Loaded = {
  readonly post: Post;
  readonly cats: readonly Category[];
  readonly comments: readonly Comment[];
  readonly voted: boolean;
  readonly voters: readonly Voter[];
  readonly shippedIn: readonly Entry[];
  readonly others: readonly Post[];
};

const loadIdea = (io: Io, tx: Tx, v: Viewer, post: Post) => {
  const staff = canModerate(v);
  return series(
    () => io.store.settings(tx),
    () => io.store.categories(tx),
    () => io.store.comments(tx, post.id),
    () => (v.userId ? io.store.votedIds(tx, v.userId).then((ids) => ids.has(post.id)) : Promise.resolve(false)),
    () => (staff ? io.store.voters(tx, post.id) : Promise.resolve([])),
    () => io.store.entriesForPost(tx, post.id),
    () => (staff ? io.store.allPosts(tx).then((all) => all.filter((p) => p.id !== post.id)) : Promise.resolve([])),
  ).then(([s, cats, comments, voted, voters, shippedIn, others]) => ({ post, s, cats, comments, voted, voters, shippedIn, others }));
};

export const ideaGate = (v: Viewer, loaded: Pick<Loaded, "post"> | undefined): Answer | undefined => {
  if (!loaded) return notFound("idea");
  if (loaded.post.merged_into) return redirect(`/p/${loaded.post.merged_into}`);
  return canSeePost(v, loaded.post) ? undefined : notFound("idea");
};

const showIdea = (io: Io, req: PageRequest, error?: string): Promise<Answer> => {
  const { v } = req;
  const id = idOf(req);
  return io
    .as(v, (tx) => (id ? io.store.post(tx, id) : Promise.resolve(undefined)).then((post) => (post ? loadIdea(io, tx, v, post) : undefined)))
    .then((loaded) => {
      const gate = ideaGate(v, loaded);
      if (gate) return gate;
      const seen = loaded!;
      const body = ideaPage({
        ...seen,
        v,
        cat: seen.cats.find((x) => x.id === seen.post.category_id),
        comments: seen.comments.filter((x) => canSeeComment(v, x)),
        now: io.now(),
        demo: io.demo,
        flash: flash(req),
        error,
      });
      return { title: seen.post.title, body, section: "ideas", status: error ? 400 : 200 };
    });
};

const newIdea: PageHandler = (io, req) => {
  const { v } = req;
  if (!canPost(v)) return signIn(req.url.slice(req.url.indexOf("/new")));
  return io.as(v, io.store.categories).then((cats) => {
    const values = { title: req.query("title") ?? "", body: "", category_id: knownCategory(req.query("category"), cats) };
    return { title: "Post an idea", body: ideaForm({ v, cats, values }), section: "ideas" };
  });
};

const createIdea: PageHandler = (io, req) => {
  const { v } = req;
  if (!canPost(v)) return signIn("/new");
  return io.as(v, io.store.categories).then((cats) =>
    req.form().then((f) => {
      const values = ideaValues(f, cats);
      const error = titleError(values);
      if (error) return { title: "Post an idea", body: ideaForm({ v, cats, values, error }), status: 400 };
      return postIdea(io, v, values).then(({ id, hidden }) => redirect(`/p/${id}?ok=${hidden ? "waiting" : "posted"}`));
    }),
  );
};

export const editGate = (v: Viewer, post: Post | undefined): { readonly post: Post } | { readonly stop: Answer } => {
  const seen = seenBy(v, post);
  if (!seen) return { stop: notFound("idea") };
  return canEditPost(v, seen) ? { post: seen } : { stop: forbidden() };
};

const forEditing = (io: Io, req: PageRequest, next: (post: Post, cats: readonly Category[]) => Answer | Promise<Answer>) =>
  io
    .as(req.v, (tx) => series(() => io.store.post(tx, idOf(req)), () => io.store.categories(tx)))
    .then(([post, cats]) => {
      const gate = editGate(req.v, post);
      return "stop" in gate ? gate.stop : next(gate.post, cats);
    });

const editForm: PageHandler = (io, req) =>
  forEditing(io, req, (post, cats) => ({ title: "Edit idea", body: ideaForm({ v: req.v, cats, values: post, editing: post }), section: "ideas" }));

const saveIdea: PageHandler = (io, req) =>
  forEditing(io, req, (post, cats) =>
    req.form().then((f) => {
      const values = ideaValues(f, cats);
      const error = titleError(values);
      if (error) return { title: "Edit idea", body: ideaForm({ v: req.v, cats, values, editing: post, error }), status: 400 };
      return io.system((tx) => io.store.updatePost(tx, post.id, values)).then(() => redirect(`/p/${post.id}?ok=saved`));
    }),
  );

const toggleVote = (io: Io, tx: Tx, v: Viewer, id: number) =>
  io.store.post(tx, id).then((found) => {
    const post = seenBy(v, found);
    if (!post || post.merged_into) return undefined;
    return io.store.votedIds(tx, v.userId).then((votes) => {
      const had = votes.has(post.id);
      return series(
        () => (had ? io.store.removeVote(tx, post.id, v.userId) : io.store.addVote(tx, post.id, v.userId)),
        () => io.store.recountVotes(tx, post.id),
        () => io.store.post(tx, post.id),
      ).then(([, , after]) => ({ voted: !had, votes: after!.vote_count }));
    });
  });

export const voteAnswer = (result: { voted: boolean; votes: number } | undefined, accept: string | undefined, to: string): Answer => {
  const json = wantsJson(accept);
  if (!result) return json ? { json: { error: { code: "NOT_FOUND", message: "No such idea." } }, status: 404 } : notFound("idea");
  return json ? { json: result } : redirect(to);
};

const vote: PageHandler = (io, req) => {
  const { v } = req;
  if (!canVote(v)) return signIn(`/p/${idOf(req)}`);
  return req.form().then((f) =>
    remember(io, v)
      .then(() => io.system((tx) => toggleVote(io, tx, v, idOf(req))))
      .then((result) => voteAnswer(result, req.accept, back(f.back, `/p/${idOf(req)}`))),
  );
};

const comment: PageHandler = (io, req) => {
  const { v } = req;
  if (!canComment(v)) return signIn(`/p/${idOf(req)}`);
  return req.form().then((f) =>
    io
      .system((tx) => io.store.post(tx, idOf(req)))
      .then((found) => {
        const post = seenBy(v, found);
        if (!post) return notFound("idea");
        const body = text(f.body, 5000);
        const after = redirect(`/p/${post.id}#comments`);
        if (!body) return after;
        return addComment(io, v, post, body, f.note === "1" && canModerate(v)).then(() => after);
      }),
  );
};

const withComment = (io: Io, req: PageRequest, next: (c: Comment) => Answer | Promise<Answer>) =>
  io.system((tx) => io.store.comment(tx, idOf(req))).then((c) => (c ? next(c) : notFound("comment")));

const deleteComment: PageHandler = (io, req) =>
  withComment(io, req, (c) => {
    if (!canDeleteComment(req.v, c)) return forbidden();
    return io.system((tx) => series(() => io.store.deleteComment(tx, c.id), () => io.store.recountComments(tx, c.post_id))).then(() => redirect(`/p/${c.post_id}#comments`));
  });

const hideComment: PageHandler = (io, req) => {
  if (!canModerate(req.v)) return forbidden();
  return req.form().then((f) =>
    withComment(io, req, (c) =>
      io
        .system((tx) => series(() => io.store.setCommentHidden(tx, c.id, f.hidden === "1"), () => io.store.recountComments(tx, c.post_id)))
        .then(() => redirect(`/p/${c.post_id}#c${c.id}`)),
    ),
  );
};

type Fields = Awaited<ReturnType<PageRequest["form"]>>;

const staffAction =
  (next: (io: Io, req: PageRequest, post: Post, f: Fields) => Answer | Promise<Answer>): PageHandler =>
  (io, req) => {
    if (!canModerate(req.v)) return forbidden();
    return io
      .system((tx) => io.store.post(tx, idOf(req)))
      .then((post) => (post ? req.form().then((f) => next(io, req, post, f)) : notFound("idea")));
  };

const setStatus = staffAction((io, req, post, f) => {
  const status = f.status;
  if (!isStatus(status)) return showIdea(io, req, "Choose a status.");
  const note = text(f.note, 2000);
  if (status === post.status && !note) return redirect(`/p/${post.id}`);
  return changeStatus(io, req.v, post, status, note, f.notify === "1").then(() => redirect(`/p/${post.id}?ok=saved`));
});

const pin = staffAction((io, _req, post, f) => io.system((tx) => io.store.setPinned(tx, post.id, f.on === "1")).then(() => redirect(`/p/${post.id}`)));

const hide = staffAction((io, _req, post, f) => io.system((tx) => io.store.setHidden(tx, post.id, f.on === "1")).then(() => redirect(back(f.back, `/p/${post.id}?ok=saved`))));

const remove = staffAction((io, _req, post, f) => io.system((tx) => io.store.deletePost(tx, post.id)).then(() => redirect(back(f.back, "/?ok=deleted"))));

const voteOnBehalf = staffAction((io, req, post, f) => {
  const address = emailAddress(f.email);
  if (!address) return showIdea(io, req, "That email doesn't look right.");
  return voteFor(io, req.v, post, address, text(f.name, 120)).then(() => redirect(`/p/${post.id}?ok=voted`));
});

const mergeInto = staffAction((io, req, post, f) => {
  const intoId = mergeTarget(f.into, post.id);
  return (intoId ? io.system((tx) => io.store.post(tx, intoId)) : Promise.resolve(undefined)).then((into) => {
    if (!into || into.merged_into) return showIdea(io, req, "Choose the idea to merge into.");
    return merge(io, req.v, post, into).then(() => redirect(`${postPath(into)}?ok=merged`));
  });
});

export const ideaRoutes = (app: Hono, on: On) => {
  app.get("/p/:id", on.page((io, req) => showIdea(io, req)));
  app.get("/p/:id/:slug", on.page((_io, req) => ({ to: `/p/${idOf(req)}`, status: 301 })));
  app.get("/new", on.page(newIdea));
  app.post("/posts", on.page(createIdea));
  app.get("/p/:id/edit", on.page(editForm));
  app.post("/posts/:id/edit", on.page(saveIdea));
  app.post("/posts/:id/vote", on.page(vote));
  app.post("/posts/:id/comments", on.page(comment));
  app.post("/comments/:id/delete", on.page(deleteComment));
  app.post("/comments/:id/hide", on.page(hideComment));
  app.post("/posts/:id/status", on.page(setStatus));
  app.post("/posts/:id/pin", on.page(pin));
  app.post("/posts/:id/hide", on.page(hide));
  app.post("/posts/:id/delete", on.page(remove));
  app.post("/posts/:id/vote-for", on.page(voteOnBehalf));
  app.post("/posts/:id/merge", on.page(mergeInto));
};
