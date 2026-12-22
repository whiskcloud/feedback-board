export type Identity = {
  audience: "anonymous" | "team" | "customer" | "service";
  userId?: string;
  email?: string;
  name?: string;
  groups: string[];
  roles: string[];
  requestId: string;
};

const list = (v: string | undefined) => (v ?? "").split(",").filter(Boolean);

export const identity = (h: (name: string) => string | undefined): Identity => ({
  audience: (h("x-whisk-audience") as Identity["audience"]) ?? "anonymous",
  userId: h("x-whisk-user-id"),
  email: h("x-whisk-email"),
  name: h("x-whisk-name"),
  groups: list(h("x-whisk-groups")),
  roles: list(h("x-whisk-roles")),
  requestId: h("x-whisk-request-id") ?? "",
});

export const appApiUrl = (queueUrl: string, path: string) => queueUrl.replace(/\/events$/, "") + path;

export const appApiRequest = (token: string, body: unknown) => ({
  method: body === undefined ? "GET" : "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const localCall = (path: string, body: unknown) => ({ path, body: { ...(body as object), html: undefined } });

export type ApiAnswer = { error?: { message?: string } };
export const apiError = (answer: ApiAnswer, status: number) => answer.error?.message ?? `Whisk API ${status}`;

export const previewEnv = (name: string | undefined) => (name ?? "").startsWith("preview:");

export const publicUrlFrom = (url: string | undefined, port: string | undefined) => (url ?? `http://localhost:${port ?? 8080}`).replace(/\/$/, "");
