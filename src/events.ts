//purity:shell
import { asSystem } from "./db.js";
import { demo } from "./demo.js";
import { pending, sender, type Mail } from "./emails.js";
import * as store from "./store.js";
import { enqueue, isPreview, log, queueAvailable, whiskApi } from "./whisk.js";

const runLater = (id: number) => void sendEmailNow(id).catch((err) => log.warn({ err: String(err), email_id: id }, "email failed"));

export const email = async (kind: string, messages: readonly Mail[]) => {
  try {
    const ids = await asSystem((tx) => Promise.all(messages.map((m) => store.queueEmail(tx, { kind, ...m }))));
    if (demo) return void (await asSystem((tx) => Promise.all(ids.map((id) => store.markEmail(tx, id, "demo")))));
    const inline = !queueAvailable() || isPreview();
    for (const id of ids) {
      if (inline) runLater(id);
      else await enqueue("email.send", { email_id: id }, `email-${id}`).catch((err) => (log.warn({ err: String(err) }, "queue refused email; sending now"), runLater(id)));
    }
  } catch (err) {
    log.error({ err: String(err), kind }, "could not queue email");
  }
};

export const sendEmailNow = async (id: number) => {
  const [found, s] = await asSystem(async (tx) => [await store.emailById(tx, id), await store.settings(tx)] as const);
  const e = pending(found);
  if (!e) return;
  await whiskApi("/email/send", { to: e.to_email, subject: e.subject, html: e.html, text: e.text, from: sender(s) });
  await asSystem((tx) => store.markEmail(tx, id, "sent"));
};

export const emailFailed = (id: number, why: string) => asSystem((tx) => store.markEmail(tx, id, "failed", why.slice(0, 500)));
