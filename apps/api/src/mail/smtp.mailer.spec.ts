import nodemailer from "nodemailer";
import { describe, expect, it, vi } from "vitest";
import { MailerError, type MailMessage } from "./mailer.port";
import { SmtpMailer } from "./smtp.mailer";

const baseMessage: MailMessage = {
  to: "client@example.com",
  subject: "Facture",
  text: "texte",
  html: "<p>html</p>",
  meta: { kind: "invoice", resourceId: "inv_1" },
};

function jsonMailer() {
  const transport = nodemailer.createTransport({ jsonTransport: true });
  const sendMail = vi.fn(async (opts: Parameters<typeof transport.sendMail>[0]) => transport.sendMail(opts));
  return { mailer: new SmtpMailer({ sendMail } as never, "noreply@x.fr"), sendMail };
}

describe("SmtpMailer", () => {
  it("est configure", () => {
    expect(new SmtpMailer({ sendMail: vi.fn() } as never, "a@b.fr").configured).toBe(true);
  });

  it("utilise MAIL_FROM comme adresse et assainit le nom (aucun CR/LF)", async () => {
    const { mailer, sendMail } = jsonMailer();
    await mailer.send({ ...baseMessage, fromName: "Acme\r\nBcc: x@y" });
    const opts = sendMail.mock.calls[0][0] as { from: { name: string; address: string } };
    expect(opts.from.address).toBe("noreply@x.fr");
    expect(opts.from.name).not.toMatch(/[\r\n]/);
    expect(opts.from.name).toContain("Acme");
  });

  it("repli sur l'adresse si pas de nom", async () => {
    const { mailer, sendMail } = jsonMailer();
    await mailer.send(baseMessage);
    expect((sendMail.mock.calls[0][0] as { from: unknown }).from).toEqual({
      name: "noreply@x.fr",
      address: "noreply@x.fr",
    });
  });

  it("transmet replyTo quand fourni, l'omet sinon", async () => {
    const { mailer, sendMail } = jsonMailer();
    await mailer.send({ ...baseMessage, replyTo: "agence@x.fr" });
    await mailer.send(baseMessage);
    expect((sendMail.mock.calls[0][0] as { replyTo?: string }).replyTo).toBe("agence@x.fr");
    expect("replyTo" in (sendMail.mock.calls[1][0] as object)).toBe(false);
  });

  it("produit le message reel avec texte, html et pieces jointes", async () => {
    const transport = nodemailer.createTransport({ jsonTransport: true });
    let raw = "";
    const mailer = new SmtpMailer(
      {
        sendMail: async (o: Parameters<typeof transport.sendMail>[0]) => {
          const r = (await transport.sendMail(o)) as unknown as { message: string };
          raw = r.message;
          return r;
        },
      } as never,
      "noreply@x.fr",
    );
    await mailer.send({
      ...baseMessage,
      attachments: [{ filename: "f.pdf", content: Buffer.from("pdf"), contentType: "application/pdf" }],
    });
    const parsed = JSON.parse(raw);
    expect(parsed.text).toBe("texte");
    expect(parsed.html).toBe("<p>html</p>");
    expect(parsed.attachments[0].filename).toBe("f.pdf");
    expect(parsed.attachments[0].contentType).toBe("application/pdf");
  });

  it("convertit toute erreur en MailerError sans fuite", async () => {
    const err = Object.assign(new Error("refus pour client@example.com via https://secret.test/x"), {
      code: "EAUTH",
    });
    const mailer = new SmtpMailer({ sendMail: vi.fn().mockRejectedValue(err) } as never, "n@x.fr");
    const caught = await mailer.send(baseMessage).catch((e: unknown) => e);
    expect(caught).toBeInstanceOf(MailerError);
    const e = caught as MailerError;
    expect(e.code).toBe("EAUTH");
    expect(`${e.message} ${e.code}`).not.toMatch(/client@example\.com|https?:/);
  });

  it("code invalide -> undefined", async () => {
    const err = Object.assign(new Error("x"), { code: "bad code client@example.com" });
    const mailer = new SmtpMailer({ sendMail: vi.fn().mockRejectedValue(err) } as never, "n@x.fr");
    const e = (await mailer.send(baseMessage).catch((x: unknown) => x)) as MailerError;
    expect(e.code).toBeUndefined();
  });
});
