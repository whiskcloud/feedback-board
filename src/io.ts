//purity:shell
import { asSystem, dbFor, type Caller } from "./db.js";
import { demo } from "./demo.js";
import { sendEmailNow } from "./events.js";
import type { Viewer } from "./model.js";
import type { Io } from "./ports.js";
import * as store from "./store.js";
import { enqueue, isPreview, log, publicUrl, queueAvailable, whiskApi } from "./whisk.js";

export const callerOf = (v: Viewer): Caller => ({ audience: v.kind, userId: v.userId });

export const io: Io = {
  store,
  system: asSystem,
  as: (v, fn) => dbFor(callerOf(v), fn),
  all: (started) => Promise.all(started),
  now: () => new Date(),
  demo,
  publicUrl,
  log,
  whiskApi,
  enqueue,
  queueAvailable,
  isPreview,
  later: (id) => void sendEmailNow(io, id).catch((err) => log.warn({ err: String(err), email_id: id }, "email failed")),
};
