import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeTargetOf } from "../src/apiCalls.ts";
import { anonymous, type Post, type Viewer } from "../src/model.ts";
import { signInGate } from "../src/requestRules.ts";
import { votedByMe } from "../src/routes/board.ts";
import { editGate, ideaGate, voteAnswer } from "../src/routes/ideas.ts";

const ana: Viewer = { kind: "customer", userId: "u1", email: "ana@example.com", name: "Ana", admin: false };
const staff: Viewer = { ...ana, kind: "team", userId: "t1" };
const post = (over: Partial<Post> = {}) => ({ id: 1, author_id: "u1", status: "review", hidden: false, merged_into: null, ...over }) as Post;

test("who may open and edit an idea", () => {
  const table: [string, Viewer, Post | undefined, number | undefined, number | "edit"][] = [
    ["missing", staff, undefined, 404, 404],
    ["another's hidden idea", ana, post({ hidden: true, author_id: "u2" }), 404, 404],
    ["your own hidden idea", ana, post({ hidden: true }), undefined, "edit"],
    ["another's idea", ana, post({ author_id: "u2" }), undefined, 403],
    ["your own once planned", ana, post({ status: "planned" }), undefined, 403],
    ["staff", staff, post({ hidden: true, status: "planned" }), undefined, "edit"],
  ];
  for (const [name, v, p, shown, edit] of table) {
    assert.equal(ideaGate(v, p && { post: p })?.status, shown, name);
    const gate = editGate(v, p);
    assert.equal("stop" in gate ? gate.stop.status : "edit", edit, name);
  }
});

test("a merged idea sends you on, and cannot be merged into", () => {
  assert.equal(ideaGate(ana, { post: post({ merged_into: 7 }) })?.to, "/p/7");
  const merged = mergeTargetOf(post({ merged_into: 7 }));
  assert.equal(merged.ok ? "ok" : merged.error.code, "IDEA_MERGED");
});

test("what needs a signed-in visitor", () => {
  const table: [string, Viewer, string, string, string | undefined, number | string | undefined][] = [
    ["reading", anonymous, "GET", "/", "text/html", undefined],
    ["posting", anonymous, "POST", "/posts", "text/html", "/.whisk/login?return=%2F"],
    ["voting with fetch", anonymous, "POST", "/posts/1/vote", "application/json", 401],
    ["signed in", ana, "POST", "/posts", "text/html", undefined],
  ];
  for (const [name, v, method, path, accept, want] of table) {
    const answer = signInGate({ v, method, path, accept });
    assert.equal(answer?.to ?? answer?.status, want, name);
  }
});

test("votes: the answer, and what your page lists", () => {
  assert.deepEqual(voteAnswer({ voted: true, votes: 2 }, "application/json", "/p/1"), { json: { voted: true, votes: 2 } });
  assert.deepEqual(voteAnswer({ voted: true, votes: 2 }, "text/html", "/p/1"), { to: "/p/1" });
  assert.equal(voteAnswer(undefined, "application/json", "/p/1").status, 404);
  const all = [post({ id: 1 }), post({ id: 2, author_id: "u2" }), post({ id: 3, author_id: "u2", hidden: true })];
  assert.deepEqual(votedByMe(ana, all, new Set([1, 2, 3])).map((p) => p.id), [2]);
});
