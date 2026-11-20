import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import { Pool } from "pg";
import { bootTestApp } from "../test-app";
import { signIn, signup, TEST_PASSWORD, type TestApp } from "../test-helpers/time-fixtures";

// Réinitialisation de mot de passe sans SMTP (D-03, ONB-02) : Postgres réel, Better Auth réel.
// Boot sans SMTP (le défaut du harnais), puis la commande est appelée comme le ferait cli.ts.

const SMTP_REFUSAL = "Le SMTP est configuré : utilisez « Mot de passe oublié » sur la page de connexion.";

interface Captured {
  out: string[];
  err: string[];
}

describe("CLI reset-password (sans SMTP)", () => {
  let app: TestApp;
  let pool: Pool;
  let resetPasswordCommand: typeof import("./reset-password").resetPasswordCommand;

  beforeAll(async () => {
    app = await bootTestApp({ smtp: false });
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    ({ resetPasswordCommand } = await import("./reset-password"));
  });

  afterAll(async () => {
    await pool.end();
    await app.stop();
  });

  function run(args: string[], env: Record<string, string | undefined> = {}): Promise<number> & { captured: Captured } {
    const captured: Captured = { out: [], err: [] };
    const promise = resetPasswordCommand(args, {
      auth: app.auth,
      db: pool,
      env,
      out: (line) => captured.out.push(line),
      err: (line) => captured.err.push(line),
    });
    return Object.assign(promise, { captured });
  }

  async function sessionOf(cookie: string): Promise<unknown> {
    const res = await fetch(`${app.baseUrl}/api/auth/get-session`, { headers: { cookie } });
    return res.json();
  }

  async function signInStatus(email: string, password: string): Promise<number> {
    const res = await fetch(`${app.baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    return res.status;
  }

  it("remplace le mot de passe, révoque les sessions et n'écrit le secret que sur la sortie de la commande", async () => {
    // Arrange
    const account = await signup(app, "reset-ok");
    expect(await sessionOf(account.cookie)).not.toBeNull();
    const spies = [
      vi.spyOn(Logger.prototype, "log"),
      vi.spyOn(Logger.prototype, "warn"),
      vi.spyOn(Logger.prototype, "error"),
      vi.spyOn(console, "log"),
    ];

    // Act
    const call = run(["reset-password", account.email.toUpperCase()]);
    const code = await call;
    const { out, err } = call.captured;
    const leaked = JSON.stringify(spies.map((spy) => spy.mock.calls));
    spies.forEach((spy) => spy.mockRestore());

    // Assert
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out).toHaveLength(1);
    const match = /^Nouveau mot de passe pour (.+) : (\S+)$/.exec(out[0]);
    expect(match).not.toBeNull();
    const [, shownEmail, newPassword] = match as RegExpExecArray;
    expect(shownEmail).toBe(account.email);
    expect(newPassword).toHaveLength(16);
    expect(leaked).not.toContain(newPassword);

    expect(await signInStatus(account.email, TEST_PASSWORD)).toBe(401);
    expect(await signInStatus(account.email, newPassword)).toBe(200);
    expect(await sessionOf(account.cookie)).toBeNull();
    // Une session neuve reste possible avec le nouveau mot de passe.
    expect(await signIn(app, account.email, newPassword)).toContain("=");
  });

  it("purge les entrées verification de l'utilisateur (jetons de réinitialisation) et laisse celles des autres", async () => {
    const account = await signup(app, "reset-verification");
    const other = await signup(app, "reset-verification-other");
    const insert = (id: string, identifier: string, value: string) =>
      pool.query(
        `INSERT INTO verification (id, identifier, value, "expiresAt") VALUES ($1, $2, $3, now() + interval '1 hour')`,
        [id, identifier, value],
      );
    await insert("verif-reset-token", "reset-password:tok-reset", account.userId);
    await insert("verif-by-email", account.email, "valeur");
    await insert("verif-other-token", "reset-password:tok-other", other.userId);

    const code = await run(["reset-password", account.email]);

    expect(code).toBe(0);
    const left = await pool.query<{ id: string }>(`SELECT id FROM verification WHERE id LIKE 'verif-%' ORDER BY id`);
    expect(left.rows.map((r) => r.id)).toEqual(["verif-other-token"]);
  });

  it("refuse un email inconnu sans rien modifier et sans mot de passe dans le message", async () => {
    const account = await signup(app, "reset-known");
    const before = await pool.query(`SELECT password FROM account WHERE "userId" = $1`, [account.userId]);

    const call = run(["reset-password", "inconnu@kessel.test"]);
    const code = await call;

    expect(code).toBe(1);
    expect(call.captured.out).toEqual([]);
    expect(call.captured.err).toHaveLength(1);
    expect(call.captured.err[0]).not.toMatch(/mot de passe pour/i);
    const after = await pool.query(`SELECT password FROM account WHERE "userId" = $1`, [account.userId]);
    expect(after.rows).toEqual(before.rows);
    expect(await signInStatus(account.email, TEST_PASSWORD)).toBe(200);
  });

  it("refuse quand le SMTP est configuré, compte intact", async () => {
    const account = await signup(app, "reset-smtp");

    const call = run(["reset-password", account.email], { SMTP_HOST: "smtp.kessel.test" });
    const code = await call;

    expect(code).toBe(1);
    expect(call.captured.out).toEqual([]);
    expect(call.captured.err).toEqual([SMTP_REFUSAL]);
    expect(await signInStatus(account.email, TEST_PASSWORD)).toBe(200);
  });

  it("traite un SMTP_HOST blanc comme absent", async () => {
    const account = await signup(app, "reset-blank");

    const call = run(["reset-password", account.email], { SMTP_HOST: "   " });

    expect(await call).toBe(0);
    expect(call.captured.out).toHaveLength(1);
  });

  it("renvoie 2 avec un usage quand les arguments manquent", async () => {
    const noEmail = run(["reset-password"]);
    const noCommand = run([]);
    const unknownCommand = run(["autre", "a@b.test"]);

    expect(await noEmail).toBe(2);
    expect(await noCommand).toBe(2);
    expect(await unknownCommand).toBe(2);
    expect(noEmail.captured.err[0]).toMatch(/reset-password <email>/);
    expect(noEmail.captured.out).toEqual([]);
  });
});
