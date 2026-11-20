import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MailMessage } from "../mail/mailer.port";
import { bootTestApp } from "../test-app";
import { TEST_PASSWORD } from "../test-helpers/time-fixtures";

// Vérification de l'email à l'inscription (plan 04-10, ONB-01). Avec SMTP : compte inactif tant que le
// lien reçu par le MAILER n'a pas été suivi. Postgres réel, un seul boot (`smtp: true` est figé à l'import).

const BOOT_TIMEOUT_MS = 180_000;
const SIGNUP = "/api/auth/sign-up/email";
const SIGNIN = "/api/auth/sign-in/email";
const VERIFY_PATH = "/verify-email";

describe("signup avec SMTP : vérification de l'email", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  const spies: ReturnType<typeof vi.spyOn>[] = [];

  const signup = (body: Record<string, unknown>): Promise<Response> =>
    fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        acceptTerms: true,
        name: "Vérifié",
        password: TEST_PASSWORD,
        callbackURL: VERIFY_PATH,
        ...body,
      }),
    });

  const signin = (email: string): Promise<Response> =>
    fetch(`${app.baseUrl}${SIGNIN}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: TEST_PASSWORD }),
    });

  const mailsTo = (email: string): MailMessage[] =>
    app.fakeMailer.sent.filter((m) => m.meta.kind === "verify-email" && m.to === email);

  const linkOf = (mail: MailMessage): string => {
    const url = /https?:\/\/\S+/.exec(mail.text)?.[0];
    if (!url) throw new Error("aucun lien dans l'email de vérification");
    const parsed = new URL(url);
    // Better Auth écrit BETTER_AUTH_URL (http://localhost) : on vise le port éphémère du harnais.
    return `${app.baseUrl}${parsed.pathname}${parsed.search}`;
  };

  const follow = (url: string): Promise<Response> => fetch(url, { redirect: "manual" });

  const emailVerified = async (email: string): Promise<boolean> => {
    const rows = await app.basePrisma.$queryRaw<{ v: boolean }[]>`SELECT "emailVerified" AS v FROM "user" WHERE email = ${email}`;
    return rows[0].v;
  };

  const countUsers = async (email: string): Promise<number> => {
    const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "user" WHERE email = ${email}`;
    return rows[0].n;
  };

  beforeAll(async () => {
    app = await bootTestApp({ smtp: true });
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

  it("(a)-(d) signup sans session, connexion refusée, email reçu, lien suivi puis connexion acceptée", async () => {
    const first = await signup({ email: "Mixed@Kessel.test" });
    const firstBody = (await first.json()) as { token: string | null; user: { email: string } };

    expect(first.status).toBe(200);
    expect(firstBody.token).toBeNull();
    expect(first.headers.get("set-cookie")).toBeNull();

    const refused = await signin("mixed@kessel.test");
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe("EMAIL_NOT_VERIFIED");

    await vi.waitFor(() => expect(mailsTo("mixed@kessel.test")).toHaveLength(1));
    const [mail] = mailsTo("mixed@kessel.test");
    expect(mail.subject).toBe("Confirmez votre adresse email");

    const verified = await follow(linkOf(mail));
    expect(verified.status).toBe(302);
    const location = verified.headers.get("location") ?? "";
    expect(location).toContain(VERIFY_PATH);
    expect(location).not.toContain("error");

    const accepted = await signin("mixed@kessel.test");
    expect(accepted.status).toBe(200);
    expect(await emailVerified("mixed@kessel.test")).toBe(true);
  });

  it("(e) un lien au jeton altéré, vide ou absent redirige avec error et le compte reste non vérifié", async () => {
    await signup({ email: "tampered@kessel.test" });
    await vi.waitFor(() => expect(mailsTo("tampered@kessel.test")).toHaveLength(1));
    const link = linkOf(mailsTo("tampered@kessel.test")[0]);
    const token = new URL(link).searchParams.get("token") as string;
    const base = `${app.baseUrl}/api/auth${VERIFY_PATH}`;
    const callback = `callbackURL=${encodeURIComponent(VERIFY_PATH)}`;
    const attempts = [
      `${base}?token=${token.slice(0, -2)}xx&${callback}`,
      `${base}?token=&${callback}`,
      `${base}?${callback}`,
    ];

    for (const url of attempts) {
      const res = await follow(url);
      expect(res.status).toBe(302);
      expect(res.headers.get("location") ?? "").toMatch(/^\/verify-email\?error=/);
    }
    expect(await emailVerified("tampered@kessel.test")).toBe(false);
    expect((await signin("tampered@kessel.test")).status).toBe(403);
  });

  it("(e) un lien sans jeton ne redirige jamais hors du site", async () => {
    const base = `${app.baseUrl}/api/auth${VERIFY_PATH}`;

    for (const callback of ["//evil.test", "https://evil.test/x", "/\\evil.test", "/\t/evil.test", "/\n/evil.test", "/%09/evil.test"]) {
      const res = await follow(`${base}?callbackURL=${encodeURIComponent(callback)}`);
      expect(res.headers.get("location") ?? "").not.toContain("evil.test");
    }
  });

  it("(f) un second signup avec la même adresse répond comme le premier, sans second compte ni email", async () => {
    const first = await signup({ email: "twice@kessel.test" });
    const firstBody = (await first.json()) as Record<string, unknown>;
    await vi.waitFor(() => expect(mailsTo("twice@kessel.test")).toHaveLength(1));

    const second = await signup({ email: "twice@kessel.test" });
    const secondBody = (await second.json()) as Record<string, unknown>;

    expect(second.status).toBe(first.status);
    expect(secondBody.token).toBeNull();
    expect(Object.keys(secondBody).sort()).toEqual(Object.keys(firstBody).sort());
    expect(Object.keys(secondBody.user as object).sort()).toEqual(Object.keys(firstBody.user as object).sort());
    expect(await countUsers("twice@kessel.test")).toBe(1);
    expect(mailsTo("twice@kessel.test")).toHaveLength(1);
  });

  it("(h) après signup, emailVerified est faux en base", async () => {
    await signup({ email: "pending@kessel.test" });

    expect(await emailVerified("pending@kessel.test")).toBe(false);
  });

  it("(g) aucun journal ne contient un jeton ni une adresse", () => {
    const logged = spies.flatMap((s) => s.mock.calls.map((args) => args.map(String).join(" ")));

    for (const line of logged) {
      expect(line).not.toMatch(/token=/);
      expect(line).not.toMatch(/@kessel\.test/i);
    }
  });
});
