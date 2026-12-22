import * as actions from "./actions.js";
import {
  apiKeyIn,
  badIdeas,
  categoryInput,
  categoryJson,
  commentInput,
  commentJson,
  entryInput,
  entryJson,
  entryRefId,
  errors,
  hiddenInput,
  ideaFilter,
  ideaInput,
  ideaJson,
  ideaPatch,
  jsonBody,
  keyViewer,
  liveIdea,
  mergeInput,
  numericId,
  page,
  paginate,
  voteInput,
  voterJson,
  type ApiError,
  type Result,
} from "./apiModel.js";
import { filterPosts, roadmap, sortPosts, uniqueSlug, type Category, type Entry, type Post, type Viewer } from "./model.js";
import { series, type Io } from "./ports.js";

export type ApiRequest = {
  readonly actor: Viewer;
  readonly id: string;
  readonly query: (name: string) => string | undefined;
  readonly body: () => Promise<unknown>;
};

export type Reply = { readonly status?: 201 | ApiError["status"]; readonly json: unknown; readonly gone?: undefined } | { readonly gone: true };

type Answering = Reply | Promise<Reply>;
export type ApiCall = (io: Io, req: ApiRequest) => Answering;

export const refused = (e: ApiError): Reply => ({ status: e.status, json: { error: { code: e.code, message: e.message, fix: e.fix } } });
const json = (value: unknown, status?: 201): Reply => ({ status, json: value });
const gone: Reply = { gone: true };

const given = <T>(r: Result<T>, next: (value: T) => Answering): Answering => (r.ok ? next(r.value) : refused(r.error));
const found = <T>(item: T | undefined, missing: ApiError, next: (item: T) => Answering): Answering => (item ? next(item) : refused(missing));
const withBody = (req: ApiRequest, next: (body: Record<string, unknown>) => Answering) => req.body().then((raw) => given(jsonBody(raw), next));

const pageOf = (req: ApiRequest) => page({ limit: req.query("limit"), offset: req.query("offset") });
const catMap = (cats: readonly Category[]) => new Map(cats.map((x) => [x.id, x]));

export const authorise = (io: Io, headers: Parameters<typeof apiKeyIn>[0]): Promise<Viewer | undefined> => {
  const raw = apiKeyIn(headers);
  if (!raw) return Promise.resolve(undefined);
  return io.system((tx) => io.store.keyFor(tx, raw)).then((key) => (key ? keyViewer(key) : undefined));
};

const findPost = (io: Io, id: number) => io.system((tx) => io.store.post(tx, id));
const liveIdeaOf = (io: Io, req: ApiRequest, next: (post: Post) => Answering) => findPost(io, numericId(req.id)).then((post) => given(liveIdea(post), next));

const ideaOut = (io: Io, id: number) =>
  io
    .system((tx) => series(() => io.store.post(tx, id), () => io.store.categories(tx)))
    .then(([post, cats]) => (post ? ideaJson(post, catMap(cats), io.publicUrl()) : undefined));

export const listIdeas: ApiCall = (io, req) =>
  given(pageOf(req), (p) =>
    io
      .system((tx) => series(() => io.store.categories(tx), () => io.store.allPosts(tx)))
      .then(([cats, posts]) =>
        given(ideaFilter({ status: req.query("status"), category: req.query("category"), q: req.query("q"), sort: req.query("sort") }, cats), (f) => {
          const listed = paginate(sortPosts(filterPosts(posts, f), f.sort, io.now()), p);
          const byId = catMap(cats);
          return json({ ideas: listed.items.map((x) => ideaJson(x, byId, io.publicUrl())), total: listed.total, next_offset: listed.next_offset });
        }),
      ),
  );

export const createIdea: ApiCall = (io, req) =>
  withBody(req, (b) =>
    io.system(io.store.categories).then((cats) =>
      given(ideaInput(b, cats), ({ author, ...values }) =>
        (author ? actions.customerByEmail(io, author.email, author.name) : Promise.resolve(req.actor))
          .then((by) => actions.postIdea(io, by, values))
          .then(({ id }) => ideaOut(io, id))
          .then((idea) => json({ idea }, 201)),
      ),
    ),
  );

export const getIdea: ApiCall = (io, req) => ideaOut(io, numericId(req.id)).then((idea) => found(idea, errors.idea, () => json({ idea })));

export const patchIdea: ApiCall = (io, req) =>
  liveIdeaOf(io, req, (post) =>
    withBody(req, (b) =>
      io.system(io.store.categories).then((cats) =>
        given(ideaPatch(b, cats, post), ({ edit, status, pinned, hidden }) =>
          io
            .system((tx) =>
              series(
                () => (edit ? io.store.updatePost(tx, post.id, edit) : Promise.resolve()),
                () => (pinned === undefined ? Promise.resolve() : io.store.setPinned(tx, post.id, pinned)),
                () => (hidden === undefined ? Promise.resolve() : io.store.setHidden(tx, post.id, hidden)),
              ),
            )
            .then(() => (status ? actions.changeStatus(io, req.actor, { ...post, ...(edit ?? {}) }, status.status, status.note, status.notify) : undefined))
            .then(() => ideaOut(io, post.id))
            .then((idea) => json({ idea })),
        ),
      ),
    ),
  );

export const deleteIdea: ApiCall = (io, req) =>
  findPost(io, numericId(req.id)).then((post) => found(post, errors.idea, ({ id }) => io.system((tx) => io.store.deletePost(tx, id)).then(() => gone)));

const unmergeable: ApiError = { ...errors.idea, status: 422, code: "MERGE_TARGET_INVALID", message: "No idea has that into_post_id." };

export const mergeTargetOf = (into: Post | undefined): Result<Post> =>
  !into ? { ok: false, error: unmergeable } : into.merged_into ? { ok: false, error: errors.merged } : { ok: true, value: into };

export const mergeIdea: ApiCall = (io, req) =>
  liveIdeaOf(io, req, (post) =>
    withBody(req, (b) =>
      given(mergeInput(b, post.id), (intoId) =>
        findPost(io, intoId).then((target) =>
          given(mergeTargetOf(target), (into) =>
            actions
              .merge(io, req.actor, post, into)
              .then(() => series(() => ideaOut(io, post.id), () => ideaOut(io, into.id)))
              .then(([merged, kept]) => json({ merged, into: kept })),
          ),
        ),
      ),
    ),
  );

export const listComments: ApiCall = (io, req) =>
  given(pageOf(req), (p) =>
    findPost(io, numericId(req.id)).then((post) =>
      found(post, errors.idea, ({ id }) =>
        io
          .system((tx) => io.store.comments(tx, id))
          .then((all) => {
            const listed = paginate(all, p);
            return json({ comments: listed.items.map(commentJson), total: listed.total, next_offset: listed.next_offset });
          }),
      ),
    ),
  );

const findComment = (io: Io, id: number) => io.system((tx) => io.store.comment(tx, id));

export const createComment: ApiCall = (io, req) =>
  liveIdeaOf(io, req, (post) =>
    withBody(req, (b) =>
      given(commentInput(b), ({ author, value, internal }) =>
        (author ? actions.customerByEmail(io, author.email, author.name) : Promise.resolve(req.actor))
          .then((by) => actions.addComment(io, by, post, value, internal))
          .then((id) => findComment(io, id))
          .then((made) => json({ comment: commentJson(made!) }, 201)),
      ),
    ),
  );

export const patchComment: ApiCall = (io, req) =>
  findComment(io, numericId(req.id)).then((comment) =>
    found(comment, errors.comment, (c) =>
      withBody(req, (b) =>
        given(hiddenInput(b), (hidden) =>
          io
            .system((tx) => series(() => io.store.setCommentHidden(tx, c.id, hidden), () => io.store.recountComments(tx, c.post_id)))
            .then(() => json({ comment: commentJson({ ...c, hidden }) })),
        ),
      ),
    ),
  );

export const deleteComment: ApiCall = (io, req) =>
  findComment(io, numericId(req.id)).then((comment) =>
    found(comment, errors.comment, (c) =>
      io.system((tx) => series(() => io.store.deleteComment(tx, c.id), () => io.store.recountComments(tx, c.post_id))).then(() => gone),
    ),
  );

export const listVotes: ApiCall = (io, req) =>
  given(pageOf(req), (p) =>
    findPost(io, numericId(req.id)).then((post) =>
      found(post, errors.idea, ({ id }) =>
        io
          .system((tx) => io.store.voters(tx, id))
          .then((all) => {
            const listed = paginate(all, p);
            return json({ votes: listed.items.map(voterJson), total: listed.total, next_offset: listed.next_offset });
          }),
      ),
    ),
  );

export const createVote: ApiCall = (io, req) =>
  liveIdeaOf(io, req, (post) =>
    withBody(req, (b) =>
      given(voteInput(b), ({ email, name }) =>
        actions
          .voteFor(io, req.actor, post, email, name)
          .then((voter) => ideaOut(io, post.id).then((idea) => json({ voter: { id: voter.userId, email: voter.email, name: voter.name }, idea }, 201))),
      ),
    ),
  );

export const listCategories: ApiCall = (io, req) =>
  given(pageOf(req), (p) =>
    io.system(io.store.categories).then((all) => {
      const listed = paginate(all, p);
      return json({ categories: listed.items.map(categoryJson), total: listed.total, next_offset: listed.next_offset });
    }),
  );

export const createCategory: ApiCall = (io, req) =>
  withBody(req, (b) =>
    given(categoryInput(b), (name) =>
      io
        .system((tx) =>
          io.store.categories(tx).then((before) => {
            const slug = uniqueSlug(name, before.map((x) => x.slug));
            return io.store
              .addCategory(tx, { name, slug })
              .then(() => io.store.categories(tx))
              .then((after) => after.find((x) => x.slug === slug)!);
          }),
        )
        .then((made) => json({ category: categoryJson(made) }, 201)),
    ),
  );

const categoryIn = (io: Io, req: ApiRequest, next: (cat: Category) => Answering) =>
  io.system(io.store.categories).then((cats) =>
    found(
      cats.find((x) => x.id === numericId(req.id)),
      errors.category,
      next,
    ),
  );

export const patchCategory: ApiCall = (io, req) =>
  categoryIn(io, req, (cat) =>
    withBody(req, (b) =>
      given(categoryInput(b), (name) => io.system((tx) => io.store.renameCategory(tx, cat.id, name)).then(() => json({ category: categoryJson({ ...cat, name }) }))),
    ),
  );

export const deleteCategory: ApiCall = (io, req) => categoryIn(io, req, (cat) => io.system((tx) => io.store.deleteCategory(tx, cat.id)).then(() => gone));

export const getRoadmap: ApiCall = (io) =>
  io
    .system((tx) => series(() => io.store.categories(tx), () => io.store.allPosts(tx)))
    .then(([cats, posts]) => {
      const byId = catMap(cats);
      return json({ columns: roadmap(posts, io.now()).map((col) => ({ status: col.status, ideas: col.posts.map((p) => ideaJson(p, byId, io.publicUrl())) })) });
    });

const entryIn = (io: Io, ref: string, next: (entry: Entry) => Answering) => {
  const id = entryRefId(ref);
  return io.system((tx) => (id === undefined ? io.store.entryBySlug(tx, ref) : io.store.entryById(tx, id))).then((entry) => found(entry, errors.entry, next));
};

const postIdsOf = (io: Io, ids: readonly number[]) =>
  io.system((tx) => io.store.entryPostIds(tx, ids)).then((links) => (id: number) => links.filter((l) => l.entry_id === id).map((l) => l.post_id));

const entryOut = (io: Io, e: Entry) => postIdsOf(io, [e.id]).then((ids) => entryJson(e, ids(e.id), io.publicUrl()));
const entryReply = (io: Io, e: Entry, status?: 201) => entryOut(io, e).then((entry) => json({ entry }, status));

const unknownIdeas = (io: Io, ids: readonly number[]) =>
  io
    .system((tx) => io.store.postsByIds(tx, ids))
    .then((posts) => {
      const known = new Set(posts.map((p) => p.id));
      return ids.filter((id) => !known.has(id));
    });

const knownIdeas = (io: Io, ids: readonly number[], next: () => Answering) => unknownIdeas(io, ids).then((missing) => (missing.length ? refused(badIdeas(missing)) : next()));

export const listEntries: ApiCall = (io, req) =>
  given(pageOf(req), (p) =>
    io
      .system((tx) => io.store.entries(tx, req.query("drafts") === "true"))
      .then((all) => {
        const listed = paginate(all, p);
        return postIdsOf(io, listed.items.map((e) => e.id)).then((ids) =>
          json({ entries: listed.items.map((e) => entryJson(e, ids(e.id), io.publicUrl())), total: listed.total, next_offset: listed.next_offset }),
        );
      }),
  );

export const createEntry: ApiCall = (io, req) =>
  withBody(req, (b) =>
    given(entryInput(b), (input) => knownIdeas(io, input.posts, () => actions.createEntry(io, req.actor, input, input.publish).then((entry) => entryReply(io, entry, 201)))),
  );

export const getEntry: ApiCall = (io, req) => entryIn(io, req.id, (entry) => entryReply(io, entry));

export const patchEntry: ApiCall = (io, req) =>
  entryIn(io, req.id, (entry) =>
    withBody(req, (b) =>
      postIdsOf(io, [entry.id]).then((ids) =>
        given(entryInput(b, { ...entry, posts: ids(entry.id) }), (input) =>
          knownIdeas(io, input.posts, () => actions.saveEntry(io, req.actor, entry, input, input.publish).then((done) => entryReply(io, done.entry))),
        ),
      ),
    ),
  );

export const publishEntry: ApiCall = (io, req) =>
  entryIn(io, req.id, (entry) => {
    if (entry.published_at) return refused(errors.published);
    return actions.publishEntry(io, req.actor, entry).then((next) => entryReply(io, next));
  });

export const deleteEntry: ApiCall = (io, req) => entryIn(io, req.id, (entry) => io.system((tx) => io.store.deleteEntry(tx, entry.id)).then(() => gone));
