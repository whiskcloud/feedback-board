//purity:shell
import type { Context, Hono } from "hono";
import { addComment, changeStatus, merge, postIdea, remember, voteFor } from "../actions.js";
import { asSystem } from "../db.js";
import { demo } from "../demo.js";
import { postPath } from "../emails.js";
import { back, emailAddress, ideaValues, knownCategory, mergeTarget, text, titleError, wantsJson } from "../input.js";
import { canComment, canDeleteComment, canEditPost, canModerate, canPost, canSeeComment, canSeePost, canVote, seenBy, statusOf, unchanged } from "../model.js";
import * as store from "../store.js";
import { ideaForm, ideaPage } from "../views/idea.js";
import { as, flash, forbidden, form, idParam, notFound, render, signIn, viewer } from "../web.js";

const showIdea = async (c: Context, error?: string) => {
  const v = viewer(c);
  const id = idParam(c);
  const staff = canModerate(v);
  const loaded = await as(c, async (tx) => {
    const post = id ? await store.post(tx, id) : undefined;
    if (!post) return undefined;
    return {
      post,
      s: await store.settings(tx),
      cats: await store.categories(tx),
      comments: await store.comments(tx, post.id),
      voted: v.userId ? (await store.votedIds(tx, v.userId)).has(post.id) : false,
      voters: staff ? await store.voters(tx, post.id) : [],
      shippedIn: await store.entriesForPost(tx, post.id),
      others: staff ? (await store.allPosts(tx)).filter((p) => p.id !== post.id) : [],
    };
  });
  if (!loaded) return notFound(c, "idea");
  if (loaded.post.merged_into) return c.redirect(`/p/${loaded.post.merged_into}`);
  const visible = canSeePost(v, loaded.post);
  if (!visible) return notFound(c, "idea");
  return render(
    c,
    loaded.post.title,
    ideaPage({
      ...loaded,
      v,
      cat: loaded.cats.find((x) => x.id === loaded.post.category_id),
      comments: loaded.comments.filter((x) => canSeeComment(v, x)),
      now: new Date(),
      demo,
      flash: flash(c),
      error,
    }),
    { section: "ideas", status: error ? 400 : 200 },
  );
};

const staffPost = async (c: Context) => {
  const v = viewer(c);
  const staff = canModerate(v);
  if (!staff) return { fail: forbidden(c) };
  const post = await asSystem((tx) => store.post(tx, idParam(c)));
  return post ? { v, post } : { fail: notFound(c, "idea") };
};

export const ideaRoutes = (app: Hono) => {
  app.get("/p/:id", (c) => showIdea(c));
  app.get("/p/:id/:slug", (c) => c.redirect(`/p/${idParam(c)}`, 301));

  app.get("/new", async (c) => {
    const v = viewer(c);
    const member = canPost(v);
    if (!member) return signIn(c, c.req.url.slice(c.req.url.indexOf("/new")));
    const cats = await as(c, store.categories);
    const category_id = knownCategory(c.req.query("category"), cats);
    return render(c, "Post an idea", ideaForm({ v, cats, values: { title: c.req.query("title") ?? "", body: "", category_id } }), { section: "ideas" });
  });

  app.post("/posts", async (c) => {
    const v = viewer(c);
    const member = canPost(v);
    if (!member) return signIn(c, "/new");
    const cats = await as(c, store.categories);
    const values = ideaValues(await form(c), cats);
    const error = titleError(values);
    if (error) return render(c, "Post an idea", ideaForm({ v, cats, values, error }), { status: 400 });
    const { id, hidden } = await postIdea(v, values);
    return c.redirect(`/p/${id}?ok=${hidden ? "waiting" : "posted"}`);
  });

  app.get("/p/:id/edit", async (c) => {
    const v = viewer(c);
    const [post, cats] = await as(c, async (tx) => [await store.post(tx, idParam(c)), await store.categories(tx)] as const);
    const seen = seenBy(v, post);
    if (!seen) return notFound(c, "idea");
    const editable = canEditPost(v, seen);
    if (!editable) return forbidden(c);
    return render(c, "Edit idea", ideaForm({ v, cats, values: seen, editing: seen }), { section: "ideas" });
  });

  app.post("/posts/:id/edit", async (c) => {
    const v = viewer(c);
    const [post, cats] = await as(c, async (tx) => [await store.post(tx, idParam(c)), await store.categories(tx)] as const);
    const seen = seenBy(v, post);
    if (!seen) return notFound(c, "idea");
    const editable = canEditPost(v, seen);
    if (!editable) return forbidden(c);
    const values = ideaValues(await form(c), cats);
    const error = titleError(values);
    if (error) return render(c, "Edit idea", ideaForm({ v, cats, values, editing: seen, error }), { status: 400 });
    await asSystem((tx) => store.updatePost(tx, seen.id, values));
    return c.redirect(`/p/${seen.id}?ok=saved`);
  });

  app.post("/posts/:id/vote", async (c) => {
    const v = viewer(c);
    const member = canVote(v);
    if (!member) return signIn(c, `/p/${idParam(c)}`);
    const f = await form(c);
    await remember(v);
    const result = await asSystem(async (tx) => {
      const post = seenBy(v, await store.post(tx, idParam(c)));
      if (!post || post.merged_into) return undefined;
      const had = (await store.votedIds(tx, v.userId)).has(post.id);
      await (had ? store.removeVote(tx, post.id, v.userId) : store.addVote(tx, post.id, v.userId));
      await store.recountVotes(tx, post.id);
      return { voted: !had, votes: (await store.post(tx, post.id))!.vote_count };
    });
    const json = wantsJson(c.req.header("accept"));
    if (!result) return json ? c.json({ error: { code: "NOT_FOUND", message: "No such idea." } }, 404) : notFound(c, "idea");
    return json ? c.json(result) : c.redirect(back(f.back, `/p/${idParam(c)}`));
  });

  app.post("/posts/:id/comments", async (c) => {
    const v = viewer(c);
    const member = canComment(v);
    if (!member) return signIn(c, `/p/${idParam(c)}`);
    const f = await form(c);
    const body = text(f.body, 5000);
    const note = f.note === "1" && canModerate(v);
    const post = seenBy(v, await asSystem((tx) => store.post(tx, idParam(c))));
    if (!post) return notFound(c, "idea");
    if (!body) return c.redirect(`/p/${post.id}#comments`);
    await addComment(v, post, body, note);
    return c.redirect(`/p/${post.id}#comments`);
  });

  app.post("/comments/:id/delete", async (c) => {
    const v = viewer(c);
    const comment = await asSystem((tx) => store.comment(tx, idParam(c)));
    if (!comment) return notFound(c, "comment");
    const allowed = canDeleteComment(v, comment);
    if (!allowed) return forbidden(c);
    await asSystem(async (tx) => {
      await store.deleteComment(tx, comment.id);
      await store.recountComments(tx, comment.post_id);
    });
    return c.redirect(`/p/${comment.post_id}#comments`);
  });

  app.post("/comments/:id/hide", async (c) => {
    const v = viewer(c);
    const staff = canModerate(v);
    if (!staff) return forbidden(c);
    const hidden = (await form(c)).hidden === "1";
    const comment = await asSystem((tx) => store.comment(tx, idParam(c)));
    if (!comment) return notFound(c, "comment");
    await asSystem(async (tx) => {
      await store.setCommentHidden(tx, comment.id, hidden);
      await store.recountComments(tx, comment.post_id);
    });
    return c.redirect(`/p/${comment.post_id}#c${comment.id}`);
  });

  app.post("/posts/:id/status", async (c) => {
    const r = await staffPost(c);
    if (r.fail) return r.fail;
    const f = await form(c);
    const status = statusOf(f.status);
    if (!status) return showIdea(c, "Choose a status.");
    const note = text(f.note, 2000);
    const same = unchanged(r.post, status, note);
    if (same) return c.redirect(`/p/${r.post.id}`);
    await changeStatus(r.v, r.post, status, note, f.notify === "1");
    return c.redirect(`/p/${r.post.id}?ok=saved`);
  });

  app.post("/posts/:id/pin", async (c) => {
    const r = await staffPost(c);
    if (r.fail) return r.fail;
    const on = (await form(c)).on === "1";
    await asSystem((tx) => store.setPinned(tx, r.post.id, on));
    return c.redirect(`/p/${r.post.id}`);
  });

  app.post("/posts/:id/hide", async (c) => {
    const r = await staffPost(c);
    if (r.fail) return r.fail;
    const f = await form(c);
    await asSystem((tx) => store.setHidden(tx, r.post.id, f.on === "1"));
    return c.redirect(back(f.back, `/p/${r.post.id}?ok=saved`));
  });

  app.post("/posts/:id/delete", async (c) => {
    const r = await staffPost(c);
    if (r.fail) return r.fail;
    const f = await form(c);
    await asSystem((tx) => store.deletePost(tx, r.post.id));
    return c.redirect(back(f.back, "/?ok=deleted"));
  });

  app.post("/posts/:id/vote-for", async (c) => {
    const r = await staffPost(c);
    if (r.fail) return r.fail;
    const f = await form(c);
    const address = emailAddress(f.email);
    if (!address) return showIdea(c, "That email doesn't look right.");
    await voteFor(r.v, r.post, address, text(f.name, 120));
    return c.redirect(`/p/${r.post.id}?ok=voted`);
  });

  app.post("/posts/:id/merge", async (c) => {
    const r = await staffPost(c);
    if (r.fail) return r.fail;
    const intoId = mergeTarget((await form(c)).into, r.post.id);
    const into = intoId ? await asSystem((tx) => store.post(tx, intoId)) : undefined;
    if (!into || into.merged_into) return showIdea(c, "Choose the idea to merge into.");
    await merge(r.v, r.post, into);
    return c.redirect(`${postPath(into)}?ok=merged`);
  });
};
