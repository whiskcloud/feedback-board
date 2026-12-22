import { notFound, signIn, type Answer, type PageRequest } from "./answers.js";
import { isApiPath, needsSignIn, wantsJson } from "./input.js";
import { signedIn } from "./model.js";

export const signInGate = (req: Pick<PageRequest, "v" | "method" | "path" | "accept">): Answer | undefined => {
  if (!needsSignIn(req.method, req.path) || signedIn(req.v)) return undefined;
  return wantsJson(req.accept) ? { json: { error: { code: "SIGN_IN", message: "Sign in first.", fix: "Sign in, then try again." } }, status: 401 } : signIn("/");
};

export const missing = (path: string): Answer =>
  isApiPath(path) ? { json: { error: { code: "NOT_FOUND", message: "There is no such API endpoint.", fix: "GET /api/v1 lists the endpoints." } }, status: 404 } : notFound();

export const refOf = (requestId: string) => requestId.replace(/[^A-Za-z0-9_-]/g, "") || "none";

export const crashed = (path: string, ref: string): Answer =>
  isApiPath(path) ? { json: { error: { code: "INTERNAL", message: "Something went wrong.", fix: `Try again. If it keeps happening, quote ${ref}.` } }, status: 500 } : { crash: ref };

export const stopGraceMs = (grace: string | undefined) => (Number(grace ?? 28) - 2) * 1000;
