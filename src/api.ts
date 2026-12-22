//purity:shell
import { Hono, type Context } from "hono";
import * as calls from "./apiCalls.js";
import { errors } from "./apiModel.js";
import { io } from "./io.js";
import type { Viewer } from "./model.js";

type Env = { Variables: { actor: Viewer } };
export const api = new Hono<Env>();

const send = (c: Context<Env>, reply: calls.Reply) => {
  if (reply.gone) return c.body(null, 204);
  return c.json(reply.json, reply.status);
};

const on = (call: calls.ApiCall) => async (c: Context<Env>) =>
  send(c, await call(io, { actor: c.get("actor"), id: c.req.param("id") ?? "", query: (name) => c.req.query(name), body: () => c.req.json().catch(() => undefined) }));

const endpoints = [
  "GET /api/v1/ideas?status=open|review|planned|progress|shipped|closed&category=id|slug&q=&sort=trending|top|new&limit=&offset=",
  "POST /api/v1/ideas {title, details?, category_id?, author_email?, author_name?}",
  "GET /api/v1/ideas/:id",
  "PATCH /api/v1/ideas/:id {title?, details?, category_id?, status?, comment_value?, notify_voters?: true, pinned?, hidden?}",
  "DELETE /api/v1/ideas/:id",
  "POST /api/v1/ideas/:id/merge {into_post_id}",
  "GET /api/v1/ideas/:id/comments?limit=&offset=",
  "POST /api/v1/ideas/:id/comments {value, internal?: false, author_email?, author_name?}",
  "PATCH /api/v1/comments/:id {hidden}",
  "DELETE /api/v1/comments/:id",
  "GET /api/v1/ideas/:id/votes?limit=&offset=",
  "POST /api/v1/ideas/:id/votes {voter_email, voter_name?}",
  "GET /api/v1/categories?limit=&offset=",
  "POST /api/v1/categories {name}",
  "PATCH /api/v1/categories/:id {name}",
  "DELETE /api/v1/categories/:id",
  "GET /api/v1/roadmap",
  "GET /api/v1/changelog?drafts=true&limit=&offset=",
  "POST /api/v1/changelog {title, details?, type?: new|improved|fixed, post_ids?: [id], publish?: false}",
  "GET /api/v1/changelog/:id",
  "PATCH /api/v1/changelog/:id {title?, details?, type?, post_ids?, publish?}",
  "POST /api/v1/changelog/:id/publish",
  "DELETE /api/v1/changelog/:id",
];

api.get("/", (c) =>
  c.json({
    endpoints,
    auth: "Authorization: Bearer <key> (or Basic auth with the key as the username, X-Api-Key, or ?token=). An admin makes keys under Manage > Settings > API keys.",
    errors: '{"error": {"code", "message", "fix"}}',
    paging: "Lists take ?limit= (1 to 200, default 50) and ?offset=, and answer total and next_offset.",
  }),
);

api.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  // doctor: allow W092
  const actor = await calls.authorise(io, { authorization: c.req.header("authorization"), xApiKey: c.req.header("x-api-key"), token: c.req.query("token") });
  if (!actor) return send(c, calls.refused(errors.key));
  c.set("actor", actor);
  await next();
});

api.get("/ideas", on(calls.listIdeas));
api.post("/ideas", on(calls.createIdea));
api.get("/ideas/:id", on(calls.getIdea));
api.patch("/ideas/:id", on(calls.patchIdea));
api.delete("/ideas/:id", on(calls.deleteIdea));
api.post("/ideas/:id/merge", on(calls.mergeIdea));
api.get("/ideas/:id/comments", on(calls.listComments));
api.post("/ideas/:id/comments", on(calls.createComment));
api.patch("/comments/:id", on(calls.patchComment));
api.delete("/comments/:id", on(calls.deleteComment));
api.get("/ideas/:id/votes", on(calls.listVotes));
api.post("/ideas/:id/votes", on(calls.createVote));
api.get("/categories", on(calls.listCategories));
api.post("/categories", on(calls.createCategory));
api.patch("/categories/:id", on(calls.patchCategory));
api.delete("/categories/:id", on(calls.deleteCategory));
api.get("/roadmap", on(calls.getRoadmap));
api.get("/changelog", on(calls.listEntries));
// doctor: allow W099
api.post("/changelog", on(calls.createEntry));
api.get("/changelog/:id", on(calls.getEntry));
// doctor: allow W099
api.patch("/changelog/:id", on(calls.patchEntry));
api.post("/changelog/:id/publish", on(calls.publishEntry));
// doctor: allow W099
api.delete("/changelog/:id", on(calls.deleteEntry));

api.notFound((c) => send(c, calls.refused(errors.endpoint)));
