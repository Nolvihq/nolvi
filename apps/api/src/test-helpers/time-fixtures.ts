import { expect, vi } from "vitest";
import type { bootTestApp } from "../test-app";
import { contentHashOf } from "./public-proposal";

// Helpers e2e partagés (temps / grille) : sessions réelles Better Auth, Postgres réel, aucun mock.
// Nom volontairement hors `.spec.ts` : fichier d'aide, pas une suite.

export type TestApp = Awaited<ReturnType<typeof bootTestApp>>;

export const TEST_PASSWORD = "Sup3r-Secret-Pw!";

const SIGNUP = "/api/auth/sign-up/email";
const SIGNIN = "/api/auth/sign-in/email";
const SET_ACTIVE = "/api/auth/organization/set-active";

const DOC = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }],
};

export interface SignedUp {
  cookie: string;
  userId: string;
  email: string;
  password: string;
}

export function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

export async function signup(app: TestApp, label: string): Promise<SignedUp> {
  const email = `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@nolvi.test`;
  const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ acceptTerms: true, email, password: TEST_PASSWORD, name: label }),
  });
  expect([200, 201]).toContain(res.status);
  const body = (await res.json()) as { user: { id: string } };
  return { cookie: cookieFrom(res), userId: body.user.id, email, password: TEST_PASSWORD };
}

/**
 * Signup d'une instance AVEC SMTP (`bootTestApp({ smtp: true })`) : le compte n'est actif qu'après le lien
 * reçu par le MAILER. Le lien est lu dans `fakeMailer.sent`, suivi sans redirection automatique, puis connexion.
 */
export async function signUpVerified(app: TestApp, label: string): Promise<SignedUp> {
  const email = `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@nolvi.test`;
  const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ acceptTerms: true, email, password: TEST_PASSWORD, name: label, callbackURL: "/verify-email" }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { user: { id: string } };

  const mail = await vi.waitFor(() => {
    const found = app.fakeMailer.sent.find((m) => m.meta.kind === "verify-email" && m.to === email);
    if (!found) throw new Error("email de vérification absent");
    return found;
  });
  const link = /https?:\/\/\S+/.exec(mail.text)?.[0];
  expect(link).toBeDefined();
  // Better Auth écrit BETTER_AUTH_URL (http://localhost) : on vise le port éphémère du harnais.
  const url = new URL(link as string);
  const verified = await fetch(`${app.baseUrl}${url.pathname}${url.search}`, { redirect: "manual" });
  expect(verified.status).toBe(302);

  const cookie = await signIn(app, email, TEST_PASSWORD);
  return { cookie, userId: body.user.id, email, password: TEST_PASSWORD };
}

/** Nouvelle session (cookie) pour un utilisateur existant. */
export async function signIn(app: TestApp, email: string, password: string): Promise<string> {
  const res = await fetch(`${app.baseUrl}${SIGNIN}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(200);
  return cookieFrom(res);
}

export async function setActive(app: TestApp, cookie: string, organizationId: string): Promise<void> {
  await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ organizationId }),
  });
}

export async function addMember(
  app: TestApp,
  ownerCookie: string,
  orgId: string,
  userId: string,
  role: "member" | "viewer",
): Promise<void> {
  await app.auth.api.addMember({
    // "viewer" est un rôle applicatif absent du type par défaut de Better Auth : cast ciblé.
    body: { userId, organizationId: orgId, role: role as "member" },
    headers: new Headers({ cookie: ownerCookie }),
  });
}

/** Seed un projet réel : contact -> deal -> proposition + ligne -> send -> sign -> project (via DB). */
export async function seedProject(app: TestApp, cookie: string): Promise<string> {
  const post = (path: string, body: unknown) =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });

  const cRes = await post("/api/contacts", {
    name: "Client",
    email: `c+${Date.now()}-${Math.random().toString(36).slice(2)}@x.test`,
  });
  expect(cRes.status).toBe(201);
  const contact = (await cRes.json()) as { id: string };

  const dRes = await post("/api/deals", { title: "Deal time", contactId: contact.id, status: "LEAD" });
  expect(dRes.status).toBe(201);
  const deal = (await dRes.json()) as { id: string };

  const pRes = await post("/api/proposals", { dealId: deal.id, title: "Prop time", bodyJson: DOC });
  expect(pRes.status).toBe(201);
  const proposal = (await pRes.json()) as { id: string };

  await post(`/api/proposals/${proposal.id}/lines`, {
    description: "Item",
    quantity: 1,
    unitPrice: 100,
    position: 0,
  });

  const sendRes = await post(`/api/proposals/${proposal.id}/send`, undefined);
  expect([200, 201]).toContain(sendRes.status);
  const { token } = (await sendRes.json()) as { token: string };

  await fetch(`${app.baseUrl}/api/public/proposals/${token}/sign`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ signerName: "Bob", signerEmail: "bob@client.test", consent: true, contentHash: await contentHashOf(app.baseUrl, token) }),
  });

  const project = await app.basePrisma.project.findFirst({ where: { proposalId: proposal.id } });
  expect(project).not.toBeNull();
  return (project as { id: string }).id;
}
