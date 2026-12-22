import { sender, type Mail } from "./emails.js";
import { oneByOne, series, type Io } from "./ports.js";

const queue = (io: Io, ids: readonly number[]) => {
  const inline = !io.queueAvailable() || io.isPreview();
  return oneByOne(ids, (id) => {
    if (inline) return Promise.resolve(io.later(id));
    return io.enqueue("email.send", { email_id: id }, `email-${id}`).catch((err: unknown) => (io.log.warn({ err: String(err) }, "queue refused email; sending now"), io.later(id)));
  });
};

export const email = (io: Io, kind: string, messages: readonly Mail[]): Promise<void> =>
  io
    .system((tx) => io.all(messages.map((m) => io.store.queueEmail(tx, { kind, ...m }))))
    .then((ids): Promise<unknown> => (io.demo ? io.system((tx) => io.all(ids.map((id) => io.store.markEmail(tx, id, "demo")))) : queue(io, ids)))
    .then(() => undefined)
    .catch((err: unknown) => io.log.error({ err: String(err), kind }, "could not queue email"));

export const sendEmailNow = (io: Io, id: number): Promise<void> =>
  io
    .system((tx) => series(() => io.store.emailById(tx, id), () => io.store.settings(tx)))
    .then(([e, s]) => {
      if (e?.status !== "pending") return undefined;
      return io
        .whiskApi("/email/send", { to: e.to_email, subject: e.subject, html: e.html, text: e.text, from: sender(s) })
        .then(() => io.system((tx) => io.store.markEmail(tx, id, "sent")))
        .then(() => undefined);
    });

export const emailFailed = (io: Io, id: number, why: string) => io.system((tx) => io.store.markEmail(tx, id, "failed", why.slice(0, 500)));
