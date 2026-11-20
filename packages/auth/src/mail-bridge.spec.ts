import { afterEach, describe, expect, it, vi } from "vitest";
import { authMailer, setAuthMailer } from "./mail-bridge";

const URL_WITH_TOKEN = "https://kessel.example/api/auth/verify-email?token=secret";
const RECIPIENT = "someone@kessel.example";

describe("pont mailer d'authentification", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sans handler enregistré, avertit sans lien ni destinataire", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await authMailer.sendVerification({ to: RECIPIENT, url: URL_WITH_TOKEN });

    expect(warn).toHaveBeenCalledWith("Pont mailer non enregistré : email d'authentification non envoyé.");
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret|someone/);
  });

  it("délègue au dernier handler enregistré", async () => {
    const first = { sendVerification: vi.fn(), sendReset: vi.fn() };
    const last = { sendVerification: vi.fn(), sendReset: vi.fn() };
    setAuthMailer(first);
    setAuthMailer(last);

    await authMailer.sendReset({ to: RECIPIENT, url: URL_WITH_TOKEN });

    expect(last.sendReset).toHaveBeenCalledWith({ to: RECIPIENT, url: URL_WITH_TOKEN });
    expect(first.sendReset).not.toHaveBeenCalled();
  });

  it("ne rejette jamais et n'écrit ni lien ni destinataire quand le handler échoue", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setAuthMailer({
      sendVerification: () => Promise.reject(new Error(`SMTP refusé pour ${RECIPIENT} ${URL_WITH_TOKEN}`)),
      sendReset: vi.fn(),
    });

    await expect(authMailer.sendVerification({ to: RECIPIENT, url: URL_WITH_TOKEN })).resolves.toBeUndefined();

    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret|someone/);
  });
});
