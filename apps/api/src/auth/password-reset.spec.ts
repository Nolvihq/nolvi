import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MailMessage } from "../mail/mailer.port";
import { bootTestApp } from "../test-app";
import { signIn, signUpVerified, TEST_PASSWORD, type SignedUp } from "../test-helpers/time-fixtures";

// Réinitialisation du mot de passe par email (plan 04-10, ONB-02). Postgres réel, un seul boot avec SMTP.

const BOOT_TIMEOUT_MS = 180_000;
const REQUEST_RESET = "/api/auth/request-password-reset";
const RESET = "/api/auth/reset-password";
const SIGNIN = "/api/auth/sign-in/email";
const SESSION = "/api/auth/get-session";
const NEW_PASSWORD = "N0uveau-Mot-De-Passe!";
const RESET_PATH = "/reset-password";

describe("réinitialisation du mot de passe", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let user: SignedUp;
  const spies: ReturnType<typeof vi.spyOn>[] = [];

  const postJson = (path: string, body: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const requestReset = (email: string): Promise<Response> =>
    postJson(REQUEST_RESET, { email, redirectTo: RESET_PATH });

  const resetMails = (email: string): MailMessage[] =>
    app.fakeMailer.sent.filter((m) => m.meta.kind === "reset-password" && m.to === email);

  const linkOf = (mail: MailMessage): string => {
    const url = /https?:\/\/\S+/.exec(mail.text)?.[0];
    if (!url) throw new Error("aucun lien dans l'email de réinitialisation");
    const parsed = new URL(url);
    return `${app.baseUrl}${parsed.pathname}${parsed.search}`;
  };

  // Suit le lien reçu et renvoie le jeton lu dans la redirection vers /reset-password?token=…
  const tokenFromLink = async (mail: MailMessage): Promise<string> => {
    const res = await fetch(linkOf(mail), { redirect: "manual" });
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location") ?? "", "http://localhost");
    expect(location.pathname).toBe(RESET_PATH);
    const token = location.searchParams.get("token");
    expect(token).toBeTruthy();
    return token as string;
  };

  const signinStatus = async (email: string, password: string): Promise<number> =>
    (await postJson(SIGNIN, { email, password })).status;

  beforeAll(async () => {
    app = await bootTestApp({ smtp: true });
    user = await signUpVerified(app, "reset");
    app.fakeMailer.reset();
    spies.push(
      vi.spyOn(Logger.prototype, "log"),
      vi.spyOn(Logger.prototype, "warn"),
      vi.spyOn(Logger.prototype, "error"),
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
    );
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    spies.forEach((s) => s.mockRestore());
    await app?.stop();
  });

  it("répond pareil pour un compte existant et pour une adresse inconnue, seul le compte existant reçoit un email", async () => {
    const known = await requestReset(user.email);
    const unknown = await requestReset("inconnu@kessel.test");

    expect(known.status).toBe(200);
    expect(unknown.status).toBe(known.status);
    expect(await unknown.json()).toEqual(await known.json());
    await vi.waitFor(() => expect(resetMails(user.email)).toHaveLength(1));
    expect(resetMails("inconnu@kessel.test")).toHaveLength(0);
    expect(resetMails(user.email)[0].subject).toBe("Réinitialisez votre mot de passe");
  });

  it("le lien mène à /reset-password?token=, le nouveau mot de passe ferme les anciennes sessions", async () => {
    const oldCookie = await signIn(app, user.email, TEST_PASSWORD);
    expect((await fetch(`${app.baseUrl}${SESSION}`, { headers: { cookie: oldCookie } })).status).toBe(200);
    app.fakeMailer.reset();
    await requestReset(user.email);
    await vi.waitFor(() => expect(resetMails(user.email)).toHaveLength(1));
    const token = await tokenFromLink(resetMails(user.email)[0]);

    const reset = await postJson(RESET, { token, newPassword: NEW_PASSWORD });

    expect(reset.status).toBe(200);
    const stale = await fetch(`${app.baseUrl}${SESSION}`, { headers: { cookie: oldCookie } });
    expect(await stale.json()).toBeNull();
    expect(await signinStatus(user.email, NEW_PASSWORD)).toBe(200);
    expect(await signinStatus(user.email, TEST_PASSWORD)).toBe(401);
  });

  it("refuse un jeton déjà utilisé et un jeton altéré", async () => {
    app.fakeMailer.reset();
    await requestReset(user.email);
    await vi.waitFor(() => expect(resetMails(user.email)).toHaveLength(1));
    const token = await tokenFromLink(resetMails(user.email)[0]);
    const first = await postJson(RESET, { token, newPassword: TEST_PASSWORD });
    expect(first.status).toBe(200);

    const replay = await postJson(RESET, { token, newPassword: NEW_PASSWORD });
    const tampered = await postJson(RESET, { token: `${token.slice(0, -2)}xx`, newPassword: NEW_PASSWORD });

    expect(replay.status).toBe(400);
    expect(tampered.status).toBe(400);
    expect(await signinStatus(user.email, TEST_PASSWORD)).toBe(200);
  });

  it("aucun journal ne contient un jeton, un lien ni une adresse", () => {
    const logged = spies.flatMap((s) => s.mock.calls.map((args) => args.map(String).join(" ")));

    for (const line of logged) {
      expect(line).not.toMatch(/token=|reset-password\//);
      expect(line).not.toMatch(/@kessel\.test/i);
    }
  });
});
