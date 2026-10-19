import { describe, expect, it, vi } from "vitest";
import { ConsoleMailer } from "./console.mailer";
import { buildMailer } from "./mailer.provider";
import { SmtpMailer } from "./smtp.mailer";
import { FakeMailer } from "../test-helpers/fake-mailer";
import { MailerError } from "./mailer.port";

const spy = () => vi.fn(() => ({ sendMail: vi.fn() }) as never);

describe("buildMailer", () => {
  it("env vide -> ConsoleMailer", () => {
    expect(buildMailer({})).toBeInstanceOf(ConsoleMailer);
  });

  it("variables vides (compose / .env.example) -> ConsoleMailer sans erreur", () => {
    const create = spy();
    const m = buildMailer(
      { SMTP_HOST: "", SMTP_PORT: "", SMTP_USER: "", SMTP_PASSWORD: "", MAIL_FROM: "" },
      create,
    );
    expect(m).toBeInstanceOf(ConsoleMailer);
    expect(create).not.toHaveBeenCalled();
  });

  it("SMTP_HOST blanc -> ConsoleMailer", () => {
    expect(buildMailer({ SMTP_HOST: "  " })).toBeInstanceOf(ConsoleMailer);
  });

  it("hote + MAIL_FROM -> SmtpMailer, 587, secure false, sans auth", () => {
    const create = spy();
    const m = buildMailer({ SMTP_HOST: "smtp.test", MAIL_FROM: "noreply@x.fr" }, create);
    expect(m).toBeInstanceOf(SmtpMailer);
    expect(create).toHaveBeenCalledWith({ host: "smtp.test", port: 587, secure: false, auth: undefined });
  });

  it("SMTP_PORT et SMTP_USER vides -> defauts", () => {
    const create = spy();
    buildMailer({ SMTP_HOST: "h", MAIL_FROM: "a@b.fr", SMTP_PORT: "", SMTP_USER: "", SMTP_PASSWORD: "" }, create);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ port: 587, auth: undefined }));
  });

  it("auth et secure transmis", () => {
    const create = spy();
    buildMailer(
      {
        SMTP_HOST: "h",
        MAIL_FROM: "a@b.fr",
        SMTP_PORT: "465",
        SMTP_USER: "u",
        SMTP_PASSWORD: "p",
        SMTP_SECURE: "true",
      },
      create,
    );
    expect(create).toHaveBeenCalledWith({
      host: "h",
      port: 465,
      secure: true,
      auth: { user: "u", pass: "p" },
    });
  });

  it("hote sans MAIL_FROM -> erreur FR", () => {
    expect(() => buildMailer({ SMTP_HOST: "smtp.test", MAIL_FROM: "" }, spy())).toThrow(
      "MAIL_FROM est requis quand SMTP_HOST est défini",
    );
  });
});

describe("FakeMailer", () => {
  it("accumule, echoue une fois, reset", async () => {
    const f = new FakeMailer();
    const msg = { to: "a@b.fr", subject: "s", text: "t", html: "h", meta: { kind: "test" as const } };
    await f.send(msg);
    expect(f.sent).toHaveLength(1);
    f.failNext = true;
    await expect(f.send(msg)).rejects.toBeInstanceOf(MailerError);
    await f.send(msg);
    expect(f.sent).toHaveLength(2);
    f.configured = false;
    expect(f.configured).toBe(false);
    f.reset();
    expect(f.sent).toHaveLength(0);
  });
});
