import { afterEach, describe, expect, it, vi } from "vitest";
import { authMailLocaleFromRequest, authMailer, isAuthMailerRegistered, setAuthMailer } from "./mail-bridge";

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

  it("journalise le nom et le code de l'erreur du handler, jamais son message", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failure = Object.assign(new Error(`refusé pour ${RECIPIENT}`), { code: "EENVELOPE" });
    setAuthMailer({ sendVerification: vi.fn(), sendReset: () => Promise.reject(failure) });

    await authMailer.sendReset({ to: RECIPIENT, url: URL_WITH_TOKEN });

    expect(warn).toHaveBeenCalledWith("Échec de l'envoi d'un email d'authentification.", {
      name: "Error",
      code: "EENVELOPE",
    });
  });

  it("isAuthMailerRegistered devient vrai une fois les handlers enregistrés", () => {
    setAuthMailer({ sendVerification: vi.fn(), sendReset: vi.fn() });

    expect(isAuthMailerRegistered()).toBe(true);
  });
});

describe("authMailLocaleFromRequest", () => {
  const request = (headers: Record<string, string>): Request => new Request("https://kessel.example/api/auth", { headers });

  it("renvoie fr sans requête", () => {
    expect(authMailLocaleFromRequest(undefined)).toBe("fr");
  });

  it("lit le cookie kessel_lang avant Accept-Language", () => {
    expect(authMailLocaleFromRequest(request({ cookie: "a=1; kessel_lang=en", "accept-language": "fr-FR" }))).toBe("en");
    expect(authMailLocaleFromRequest(request({ cookie: "kessel_lang=fr", "accept-language": "en-GB" }))).toBe("fr");
  });

  it("retombe sur la première balise d'Accept-Language", () => {
    expect(authMailLocaleFromRequest(request({ "accept-language": "en-GB,fr;q=0.8" }))).toBe("en");
    expect(authMailLocaleFromRequest(request({ "accept-language": "fr-FR,en;q=0.8" }))).toBe("fr");
  });

  it("normalise toute valeur inconnue ou hostile en fr", () => {
    expect(authMailLocaleFromRequest(request({ cookie: "kessel_lang=../../etc/passwd" }))).toBe("fr");
    expect(authMailLocaleFromRequest(request({ "accept-language": "english" }))).toBe("fr");
    expect(authMailLocaleFromRequest(request({}))).toBe("fr");
  });
});

describe("pont mailer d'authentification : langue", () => {
  afterEach(() => vi.restoreAllMocks());

  it("transmet la langue au handler enregistré", async () => {
    const handlers = { sendVerification: vi.fn(), sendReset: vi.fn() };
    setAuthMailer(handlers);

    await authMailer.sendReset({ to: RECIPIENT, url: URL_WITH_TOKEN, locale: "en" });

    expect(handlers.sendReset).toHaveBeenCalledWith({ to: RECIPIENT, url: URL_WITH_TOKEN, locale: "en" });
  });

  it("n'écrit ni lien ni destinataire quand l'envoi anglais échoue", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setAuthMailer({
      sendVerification: vi.fn(),
      sendReset: () => Promise.reject(new Error(`SMTP refusé pour ${RECIPIENT} ${URL_WITH_TOKEN}`)),
    });

    await authMailer.sendReset({ to: RECIPIENT, url: URL_WITH_TOKEN, locale: "en" });

    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret|someone/);
  });
});
