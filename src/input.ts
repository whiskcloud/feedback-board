import { isColor, isLabel, validEmail, type Label } from "./model.js";
import type { Settings } from "./store.js";

export const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim().slice(0, max) : "");
export const posInt = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 2_147_483_647 ? n : 0;
};
export const back = (v: unknown, fallback: string) => (typeof v === "string" && /^\/(?!\/)/.test(v) ? v : fallback);

type Fields = Readonly<Record<string, unknown>>;

export const emailAddress = (v: unknown): string | undefined => {
  const address = text(v, 254).toLowerCase();
  return validEmail(address) ? address : undefined;
};

export const knownCategory = (v: unknown, cats: readonly { id: number }[]) => {
  const id = posInt(v);
  return cats.some((x) => x.id === id) ? id : null;
};

export const ideaValues = (f: Fields, cats: readonly { id: number }[]) => ({ title: text(f.title, 140), body: text(f.body, 10_000), category_id: knownCategory(f.category_id, cats) });

export const titleError = (values: { title: string }) => (values.title.length < 3 ? "Give your idea a title." : undefined);

export const mergeTarget = (v: unknown, postId: number) => {
  const into = posInt(v);
  return into === postId ? 0 : into;
};

export const entryValues = (f: Fields) => {
  const ids = ([] as unknown[]).concat(f.posts ?? []).map(posInt).filter((n) => n > 0);
  const label: Label = isLabel(f.label) ? f.label : "new";
  return { title: text(f.title, 140), body: text(f.body, 20_000), label, posts: [...new Set(ids)].slice(0, 50), publish: f.publish === "1" };
};

const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const settingsValues = (f: Fields, old: Settings): Settings => ({
  board_name: text(f.board_name, 60) || old.board_name,
  tagline: text(f.tagline, 200),
  accent: isColor(text(f.accent, 7)) ? text(f.accent, 7) : old.accent,
  review_new: f.review_new === "1",
  email_from: text(f.email_from, 254),
  timezone: validZone(text(f.timezone, 60)) ? text(f.timezone, 60) : old.timezone,
  has_sample: old.has_sample,
});

export const settingsError = (s: Pick<Settings, "email_from">) => (s.email_from && !validEmail(s.email_from) ? "That email doesn't look right." : undefined);

export const fontName = (file: string) => (/^[a-z0-9-]+\.woff2$/.test(file) ? file : undefined);

export const needsSignIn = (method: string, path: string) => !(method === "GET" || method === "HEAD" || path.startsWith("/.whisk/") || path.startsWith("/demo/"));

export const wantsJson = (accept: string | undefined) => accept?.includes("json") ?? false;

export const isApiPath = (path: string) => path.startsWith("/api/");

export const pendingMigrations = (files: readonly string[], done: ReadonlySet<string>) => files.filter((f) => f.endsWith(".sql") && !done.has(f)).toSorted();
