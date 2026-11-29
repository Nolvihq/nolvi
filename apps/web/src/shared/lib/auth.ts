// Client auth minimal — Better Auth HTTP endpoints via le proxy Vite /api.
// Pas de better-auth/client installé côté web : appels fetch directs sur les endpoints standard.
// Credentials "include" → cookie httpOnly de session envoyé automatiquement.

import { languageHeaders } from "@/shared/i18n";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

export interface Session {
  id: string;
  userId: string;
  expiresAt: string;
}

export interface SessionData {
  session: Session;
  user: SessionUser;
}

export async function getSession(): Promise<SessionData | null> {
  const res = await fetch("/api/auth/get-session", {
    credentials: "include",
    headers: languageHeaders(),
  });
  if (!res.ok) return null;
  const data = await res.json();
  if (!data?.session) return null;
  return data as SessionData;
}

// Erreur d'authentification typée : le texte affiché vient de `code` et `status` (entities/auth/model),
// jamais du message brut du serveur.
export class AuthRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
  ) {
    super(`Auth ${status}${code ? ` ${code}` : ""}`);
    this.name = "AuthRequestError";
  }
}

const VERIFY_EMAIL_CALLBACK = "/verify-email";
const RESET_PASSWORD_REDIRECT = "/reset-password";

async function postAuth(path: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`/api/auth${path}`, {
    method: "POST",
    credentials: "include",
    headers: { ...languageHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data: unknown = await res.json().catch(() => null);
  const record = data !== null && typeof data === "object" ? (data as Record<string, unknown>) : {};
  if (!res.ok) {
    throw new AuthRequestError(res.status, typeof record.code === "string" ? record.code : null);
  }
  return record;
}

export async function signIn(email: string, password: string): Promise<void> {
  await postAuth("/sign-in/email", { email, password });
}

export interface SignUpInput {
  email: string;
  password: string;
  name: string;
  acceptTerms: boolean;
  installCode?: string;
  captchaPayload?: string;
}

// `sessionCreated` est faux quand la vérification d'email est active : l'API ne renvoie pas de session.
export async function signUp(input: SignUpInput): Promise<{ sessionCreated: boolean }> {
  const body = await postAuth("/sign-up/email", {
    ...input,
    callbackURL: VERIFY_EMAIL_CALLBACK,
  });
  return { sessionCreated: body.token != null };
}

export async function sendVerificationEmail(email: string): Promise<void> {
  await postAuth("/send-verification-email", { email, callbackURL: VERIFY_EMAIL_CALLBACK });
}

export async function requestPasswordReset(email: string): Promise<void> {
  await postAuth("/request-password-reset", { email, redirectTo: RESET_PASSWORD_REDIRECT });
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  await postAuth("/reset-password", { token, newPassword });
}

export async function signOut(): Promise<void> {
  await fetch("/api/auth/sign-out", {
    method: "POST",
    credentials: "include",
    headers: languageHeaders(),
  });
}
