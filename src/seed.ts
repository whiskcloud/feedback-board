//purity:shell
import { asSystem, type Tx } from "./db.js";
import { categoryColumns, entryRows, IDEAS, ideaRow, noteRow, peopleColumns, team, voterIds, type SampleIdea } from "./seedData.js";

const addCategories = (tx: Tx) => {
  const { slugs, names, positions } = categoryColumns();
  return tx`insert into categories (slug, name, position) select * from unnest(${tx.array(slugs)}::text[], ${tx.array(names)}::text[], ${tx.array(positions)}::int[])`;
};

const addIdea = async (tx: Tx, now: Date, cats: ReadonlyMap<string, number>, idea: SampleIdea) => {
  const p = ideaRow(now, cats, idea);
  const [row] = await tx<{ id: number }[]>`insert into posts (category_id, title, body, status, author_id, author_name, pinned, created_at, status_at, sample)
      values (${p.category_id}, ${idea.title}, ${idea.body}, ${idea.status}, ${p.author_id}, ${p.author_name}, ${p.pinned}, ${p.created_at}, ${p.status_at}, true) returning id`;
  await tx`insert into votes (post_id, user_id, created_at) select ${row!.id}, unnest(${tx.array(voterIds(idea, row!.id))}::text[]), ${p.voted_at}`;
  for (const c of p.comments)
    await (c.status
      ? tx`insert into comments (post_id, author_id, author_name, team, kind, status, body, created_at) values (${row!.id}, ${c.author_id}, ${c.author_name}, true, 'status', ${c.status}, ${c.body}, ${c.created_at})`
      : tx`insert into comments (post_id, author_id, author_name, team, kind, body, created_at)
          values (${row!.id}, ${c.author_id}, ${c.author_name}, ${c.team}, 'comment', ${c.body}, ${c.created_at})`);
  return row!.id;
};

const addIdeas = async (tx: Tx, now: Date, cats: ReadonlyMap<string, number>, [idea, ...rest]: readonly SampleIdea[]): Promise<[string, number][]> =>
  idea ? [[idea.title, await addIdea(tx, now, cats, idea)], ...(await addIdeas(tx, now, cats, rest))] : [];

const sample = async (tx: Tx, now: Date) => {
  await tx`update settings set board_name = 'Acme feedback', tagline = 'Tell us what would make Acme better. Vote for the ideas you want most.', has_sample = true where id = 1`;
  const people = peopleColumns();
  await tx`insert into people (user_id, email, name, email_updates, sample)
    select *, true from unnest(${tx.array(people.ids)}::text[], ${tx.array(people.emails)}::text[], ${tx.array(people.names)}::text[], ${tx.array(people.updates)}::bool[])`;
  const cats = new Map((await tx<{ id: number; slug: string }[]>`select id, slug from categories`).map((c) => [c.slug, c.id]));
  const ids = new Map(await addIdeas(tx, now, cats, IDEAS));
  const note = noteRow(now);
  await tx`insert into comments (post_id, author_id, author_name, team, kind, body, created_at)
    values (${ids.get(note.idea)!}, ${team.id}, ${team.name}, true, 'note', ${note.body}, ${note.at})`;
  await tx`update posts p set vote_count = (select count(*) from votes v where v.post_id = p.id),
    comment_count = (select count(*) from comments c where c.post_id = p.id and c.kind = 'comment' and not c.hidden)`;
  for (const e of entryRows(now)) {
    const [row] = await tx<{ id: number }[]>`insert into entries (slug, title, body, label, published_at, created_at, sample) values (${e.slug}, ${e.title}, ${e.body}, ${e.label}, ${e.at}, ${e.at}, true) returning id`;
    for (const t of e.ships) await tx`insert into entry_posts (entry_id, post_id) values (${row!.id}, ${ids.get(t)!})`;
  }
  await tx`insert into entries (slug, title, body, label, sample) values ('recurring-invoices', 'Recurring invoices', 'Set any invoice to repeat monthly, quarterly or yearly.', 'new', true)`;
};

export const seed = (now: Date, opts: { sample: boolean } = { sample: true }) =>
  asSystem(async (tx) => {
    // doctor: allow W098
    const [row] = await tx<{ n: number }[]>`select (select count(*) from categories) + (select count(*) from posts) as n`;
    const existing = Number(row?.n);
    if (existing) return false;
    await addCategories(tx);
    if (opts.sample) await sample(tx, now);
    return true;
  });
