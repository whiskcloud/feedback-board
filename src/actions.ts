import { replyEmail, shippedEmail, statusEmail, type Mail } from "./emails.js";
import { email } from "./events.js";
import { canModerate, claimsPlaceholder, displayName, mergeVotes, placeholderId, recipientPosts, recipients, replyTo, uniqueSlug, type Entry, type Label, type Person, type Post, type Status, type Viewer } from "./model.js";
import { oneByOne, series, type Io } from "./ports.js";
import type { Settings } from "./store.js";
import type { Tx } from "./db.js";

export const remember = (io: Io, v: Viewer) => {
  const placeholder = claimsPlaceholder(v);
  return placeholder
    ? io.system((tx) => io.store.rememberPerson(tx, { user_id: v.userId, email: v.email, name: v.name }, placeholder)).then(() => undefined)
    : Promise.resolve();
};

export const customerByEmail = (io: Io, address: string, name: string): Promise<Viewer> =>
  io.system((tx) =>
    io.store.personByEmail(tx, address).then((known) => {
      const userId = known?.user_id ?? placeholderId(address);
      const customer: Viewer = { kind: "customer", userId, email: address, name: known?.name || name, admin: false };
      if (known) return customer;
      return io.store.placeholderPerson(tx, { user_id: userId, email: address, name }).then(() => customer);
    }),
  );

const tell = (io: Io, kind: string, postId: number, actorId: string, make: (s: Settings, to: Person) => Mail) =>
  io
    .system((tx) => io.store.followerIds(tx, postId).then((ids) => series(() => io.store.settings(tx), () => io.store.people(tx, ids).then((found) => recipients(found, ids, actorId)))))
    .then(([s, people]) => {
      if (!people.length) return undefined;
      return email(io, kind, people.map((p) => make(s, p)));
    });

const tellAuthor = (io: Io, postId: number, authorId: string, from: Viewer, body: string) =>
  io
    .system((tx) =>
      series(
        () => io.store.settings(tx),
        () => io.store.post(tx, postId),
        (): Promise<Person[]> => io.store.people(tx, [authorId]).then((found) => recipients(found, [authorId], from.userId)),
      ),
    )
    .then(([s, post, people]) => {
      if (!post || !people.length) return undefined;
      return email(io, "reply", people.map((p) => replyEmail(s, io.publicUrl(), p, post, { name: displayName(from), team: false }, body)));
    });

export const postIdea = (io: Io, v: Viewer, values: { title: string; body: string; category_id: number | null }) =>
  remember(io, v)
    .then(() => io.system(io.store.settings))
    .then((s) => {
      const hidden = s.review_new && !canModerate(v);
      return io
        .system((tx) =>
          io.store
            .insertPost(tx, { ...values, author_id: v.userId, author_name: displayName(v), hidden })
            .then((id) => series(() => io.store.addVote(tx, id, v.userId), () => io.store.recountVotes(tx, id)).then(() => id)),
        )
        .then((id) => ({ id, hidden }));
    });

export const addComment = (io: Io, v: Viewer, post: Post, body: string, note: boolean) => {
  const { team, internal, to } = replyTo(v, post, note);
  const notify = {
    followers: () => tell(io, "reply", post.id, v.userId, (s, person) => replyEmail(s, io.publicUrl(), person, post, { name: displayName(v), team: true }, body)),
    author: () => tellAuthor(io, post.id, post.author_id, v, body),
    nobody: () => Promise.resolve(),
  };
  return remember(io, v)
    .then(() =>
      io.system((tx) =>
        io.store
          .addComment(tx, { post_id: post.id, author_id: v.userId, author_name: displayName(v), team, kind: internal ? "note" : "comment", body })
          .then((id) => io.store.recountComments(tx, post.id).then(() => id)),
      ),
    )
    .then((id) => notify[to]().then(() => id));
};

export const changeStatus = (io: Io, v: Viewer, post: Post, status: Status, note: string, notify: boolean) =>
  remember(io, v)
    .then(() =>
      io.system((tx) =>
        series(
          () => io.store.setStatus(tx, post.id, status),
          () => io.store.addComment(tx, { post_id: post.id, author_id: v.userId, author_name: displayName(v), team: true, kind: "status", status, body: note }),
        ),
      ),
    )
    .then(() => {
      if (!notify) return undefined;
      return tell(io, "status", post.id, v.userId, (s, to) => statusEmail(s, io.publicUrl(), to, post, status, note));
    });

export const voteFor = (io: Io, v: Viewer, post: Post, address: string, name: string) =>
  customerByEmail(io, address, name).then((customer) =>
    io.system((tx) => series(() => io.store.addVote(tx, post.id, customer.userId, v.userId), () => io.store.recountVotes(tx, post.id))).then(() => customer),
  );

export const merge = (io: Io, v: Viewer, post: Post, into: Post) =>
  io.system((tx) =>
    series(() => io.store.voterIds(tx, post.id), () => io.store.voterIds(tx, into.id)).then(([from, have]) => {
      const gained = mergeVotes({ author_id: post.author_id, voters: from }, have);
      return series(
        () => io.store.moveVotes(tx, post.id, into.id, gained),
        () => io.store.markMerged(tx, post.id, into.id),
        () => io.store.addComment(tx, { post_id: into.id, author_id: v.userId, author_name: displayName(v), team: true, kind: "merged", body: `merged "${post.title}" into this idea` }),
        () => io.store.recountVotes(tx, into.id),
        () => io.store.recountVotes(tx, post.id),
      );
    }),
  );

const markShipped = (io: Io, tx: Tx, p: Post, entry: Entry, actor: Viewer) =>
  series(
    () => io.store.setStatus(tx, p.id, "shipped"),
    () => io.store.addComment(tx, { post_id: p.id, author_id: actor.userId, author_name: displayName(actor), team: true, kind: "status", status: "shipped", body: `[${entry.title}](/changelog/${entry.slug})` }),
  );

const shippedFollowers = (io: Io, tx: Tx, entry: Entry, actor: Viewer) =>
  io.store
    .entryPostIds(tx, [entry.id])
    .then((links) => io.store.postsByIds(tx, links.map((r) => r.post_id)))
    .then((posts) => oneByOne(posts.filter((p) => p.status !== "shipped"), (p) => markShipped(io, tx, p, entry, actor)).then(() => posts))
    .then((posts) => io.all(posts.map((p) => io.store.followerIds(tx, p.id).then((ids) => ({ post: p, ids })))))
    .then((followers) =>
      io.store
        .people(tx, [...new Set(followers.flatMap((f) => f.ids))])
        .then((people) => io.store.settings(tx).then((s) => ({ s, followers, people }))),
    );

const ship = (io: Io, entry: Entry, actor: Viewer) =>
  io
    .system((tx) => shippedFollowers(io, tx, entry, actor))
    .then(({ s, followers, people }) => {
      const told = recipientPosts(followers, people, actor.userId);
      if (!told.length) return undefined;
      return email(io, "shipped", told.map(({ to, posts }) => shippedEmail(s, io.publicUrl(), to, entry, posts)));
    });

export type EntryValues = { title: string; body: string; label: Label; posts: readonly number[] };

const saved = (io: Io, tx: Tx, id: number) => io.store.entryById(tx, id).then((entry) => entry!);

const shipIf = (io: Io, publishing: boolean, entry: Entry, v: Viewer) => (publishing ? ship(io, entry, v) : Promise.resolve()).then(() => entry);

export const createEntry = (io: Io, v: Viewer, values: EntryValues, publish: boolean) =>
  remember(io, v)
    .then(() =>
      io.system((tx) =>
        io.store
          .entrySlugs(tx)
          .then((taken) => io.store.insertEntry(tx, { ...values, slug: uniqueSlug(values.title, taken) }))
          .then((id) =>
            series(
              () => io.store.setEntryPosts(tx, id, values.posts),
              () => (publish ? io.store.publishEntry(tx, id) : Promise.resolve()),
              () => saved(io, tx, id),
            ),
          )
          .then(([, , entry]) => entry),
      ),
    )
    .then((entry) => shipIf(io, publish, entry, v));

export const saveEntry = (io: Io, v: Viewer, entry: Entry, values: EntryValues, publish: boolean) => {
  const publishing = publish && !entry.published_at;
  return io
    .system((tx) =>
      series(
        () => io.store.updateEntry(tx, entry.id, values),
        () => io.store.setEntryPosts(tx, entry.id, values.posts),
        () => (publishing ? io.store.publishEntry(tx, entry.id) : Promise.resolve()),
        () => saved(io, tx, entry.id),
      ),
    )
    .then(([, , , next]) => shipIf(io, publishing, next, v))
    .then((next) => ({ entry: next, published: publishing }));
};

export const publishEntry = (io: Io, v: Viewer, entry: Entry) => {
  if (entry.published_at) return Promise.resolve(entry);
  return io
    .system((tx) => io.store.publishEntry(tx, entry.id).then(() => saved(io, tx, entry.id)))
    .then((next) => shipIf(io, true, next, v));
};
