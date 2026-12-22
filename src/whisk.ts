//purity:shell
import { Inngest } from "inngest";
import pino from "pino";
import { apiError, appApiRequest, appApiUrl, localCall, previewEnv, publicUrlFrom, type ApiAnswer } from "./whiskRules.js";

export const env = (name: string, fallback?: string): string => {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`${name} is not set`);
  return v;
};

export const log = pino({ level: process.env.LOG_LEVEL ?? "info", base: { app: process.env.WHISK_APP_NAME } });

export const whiskApi = async <T>(path: string, body?: unknown): Promise<T> => {
  const connected = queueAvailable();
  if (!connected) {
    log.info(localCall(path, body), "local run: Whisk API call not made");
    return {} as T;
  }
  const res = await fetch(appApiUrl(env("WHISK_QUEUE_URL"), path), { ...appApiRequest(env("WHISK_SERVICE_TOKEN"), body), signal: AbortSignal.timeout(15_000) });
  const json = (await res.json().catch(() => ({}))) as ApiAnswer;
  if (!res.ok) throw new Error(apiError(json, res.status));
  return json as T;
};

export const inngest = new Inngest({
  id: process.env.WHISK_APP_NAME ?? "feedback",
  eventKey: process.env.WHISK_INNGEST_EVENT_KEY,
  signingKey: process.env.WHISK_INNGEST_SIGNING_KEY,
  baseUrl: process.env.WHISK_INNGEST_URL,
  isDev: process.env.WHISK_DEV === "1",
  logger: log,
});

export const queueAvailable = () => !!process.env.WHISK_QUEUE_URL && !!process.env.WHISK_SERVICE_TOKEN;
export const isPreview = () => previewEnv(process.env.WHISK_ENV);

export const enqueue = async (name: string, data: unknown, dedupeKey?: string): Promise<void> => {
  const res = await fetch(env("WHISK_QUEUE_URL"), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env("WHISK_SERVICE_TOKEN")}` },
    body: JSON.stringify({ name, data, dedupe_key: dedupeKey }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`enqueue ${name}: ${res.status} ${await res.text()}`);
};

export const publicUrl = () => publicUrlFrom(process.env.WHISK_PUBLIC_URL, process.env.PORT);
