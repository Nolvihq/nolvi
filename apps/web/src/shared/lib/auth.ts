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

export interface SsoSignInInput {
  providerId: string;
  callbackURL: string;
  errorCallbackURL: string;
}

// Démarre la connexion SSO et renvoie l'URL du fournisseur d'identité. Le corps est reconstruit avec exactement
// ces trois clés : la garde du serveur (plan 02.2-02) refuse toute autre clé (domaine, e-mail, portées).
// L'URL doit être http(s) : jamais de navigation vers un autre schéma, quoi que réponde le serveur.
export async function startSsoSignIn({ providerId, callbackURL, errorCallbackURL }: SsoSignInInput): Promise<string> {
  const record = await postAuth("/sign-in/sso", { providerId, callbackURL, errorCallbackURL });
  if (typeof record.url !== "string") throw new AuthRequestError(0, null);
  let protocol: string;
  try {
    protocol = new URL(record.url).protocol;
  } catch {
    throw new AuthRequestError(0, null);
  }
  if (protocol !== "https:" && protocol !== "http:") throw new AuthRequestError(0, null);
  return record.url;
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
