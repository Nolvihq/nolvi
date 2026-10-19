import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConsoleMailer } from "./console.mailer";

describe("ConsoleMailer", () => {
  afterEach(() => vi.restoreAllMocks());

  it("n'est pas configure", () => {
    expect(new ConsoleMailer().configured).toBe(false);
  });

  it("journalise uniquement kind et resourceId", async () => {
    const spy = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    await new ConsoleMailer().send({
      to: "client@example.com",
      subject: "Sujet secret",
      text: "corps texte https://pay.test/abc",
      html: '<a href="https://pay.test/abc">x</a>',
      attachments: [{ filename: "facture-42.pdf", content: Buffer.from("x"), contentType: "application/pdf" }],
      meta: { kind: "invoice", resourceId: "inv_1" },
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const logged = String(spy.mock.calls[0][0]);
    expect(logged).toContain("invoice");
    expect(logged).toContain("inv_1");
    expect(logged).not.toMatch(/client@example|http|corps|Sujet|facture-42|html/);
  });

  it("resourceId absent -> tiret", async () => {
    const spy = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    await new ConsoleMailer().send({ to: "a@b.fr", subject: "s", text: "t", html: "h", meta: { kind: "test" } });
    expect(String(spy.mock.calls[0][0])).toContain("ressource=-");
  });
});
