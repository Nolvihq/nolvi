// Client API typé du web — couche `shared/api` de la FSD.
//
// Toutes les requêtes ciblent `/api${path}` :
// - en dev, le proxy Vite (vite.config.ts) renvoie `/api` -> http://localhost:3000 (l'api NestJS) ;
// - en prod, Caddy sert `/api/*` (même origine, pas de CORS).
// `credentials: "include"` envoie le cookie de session Better Auth (autorisation prouvée serveur).
// Le web ne stocke AUCUN token (cookie httpOnly) — défense XSS par défaut.

import { ACCOUNT_ERROR_CODE } from "@nolvi/shared";
import { languageHeaders } from "@/shared/i18n";

type QueryParams = Record<string, string>;

// Erreur HTTP typée : porte le code statut pour que l'UI distingue les classes d'échec sans parser
// un message (ex. 503 = feature désactivée vs 4xx/5xx = échec générique — moteur IA Plan 04-03).
// Le message reste `API ${status}` (rétro-compatible avec les `Error` attrapés génériquement).
// `body` = corps JSON de l'erreur quand il existe (ex. `{ invoiceId }` d'un 409), sinon undefined.
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body?: unknown,
  ) {
    super(`API ${status}`);
    this.name = "ApiError";
  }
}

/** Code métier du corps d'erreur (jamais le statut seul, D-20, D-22) ; null si absent ou d'un autre type. */
export function apiErrorCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const body = error.body;
  if (typeof body !== "object" || body === null) return null;
  const code = (body as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

/** 403 de la garde API des CGU : l'utilisateur doit accepter la version en vigueur (code TERMS_PENDING). */
export function isTermsPendingError(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 403) return false;
  const body = error.body;
  return typeof body === "object" && body !== null && (body as { code?: unknown }).code === ACCOUNT_ERROR_CODE.TERMS_PENDING;
}

// Corps JSON d'une réponse en erreur (ex. `QUOTA_EXCEEDED`), undefined s'il est absent ou non JSON.
async function readErrorBody(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    // Corps absent ou non JSON : l'erreur reste portée par le seul statut.
    return undefined;
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  query?: QueryParams,
  signal?: AbortSignal,
): Promise<T> {
  const qs = query ? "?" + new URLSearchParams(query).toString() : "";
  const res = await fetch(`/api${path}${qs}`, {
    method,
    credentials: "include",
    headers: { ...languageHeaders(), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });

  if (!res.ok) {
    throw new ApiError(res.status, await readErrorBody(res));
  }

  // 204 No Content : pas de corps à parser.
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

// GET binaire (export PDF) : récupère un Blob via la même session (credentials:include). Aucun token
// en localStorage — le download PDF passe par le cookie httpOnly (T-3-web-auth).
async function getBlob(path: string): Promise<Blob> {
  const res = await fetch(`/api${path}`, { method: "GET", credentials: "include", headers: languageHeaders() });
  if (!res.ok) {
    throw new ApiError(res.status, await readErrorBody(res));
  }
  return res.blob();
}

export const api = {
  get: <T>(path: string, query?: QueryParams): Promise<T> =>
    request<T>("GET", path, undefined, query),
  post: <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> =>
    request<T>("POST", path, body, undefined, signal),
  put: <T>(path: string, body?: unknown): Promise<T> => request<T>("PUT", path, body),
  patch: <T>(path: string, body?: unknown): Promise<T> =>
    request<T>("PATCH", path, body),
  del: <T>(path: string): Promise<T> => request<T>("DELETE", path),
  getBlob,
};
