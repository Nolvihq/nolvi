import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthMailHandlers } from "@kessel/auth";
import { AuthMailBridge } from "./auth-mail-bridge";
import type { MailerPort } from "./mailer.port";

const RECIPIENT = "someone@kessel.example";

// Le pont enregistre ses handlers auprès de @kessel/auth : on les capture au lieu de passer par Better Auth.
// @kessel/auth exige DATABASE_URL à l'import (le pool pg ne se connecte qu'à la première requête).
const registered = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
  return { handlers: null as AuthMailHandlers | null };
});
vi.mock("@kessel/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@kessel/auth")>()),
  setAuthMailer: (handlers: AuthMailHandlers) => {
    registered.handlers = handlers;
  },
}));

describe("AuthMailBridge", () => {
  afterEach(() => vi.restoreAllMocks());

  it("journalise le type, le nom et le code de l'erreur d'envoi, jamais son message ni le destinataire", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const failure = Object.assign(new Error(`refusé pour ${RECIPIENT}`), { code: "EENVELOPE" });
    const mailer: MailerPort = { send: () => Promise.reject(failure) } as unknown as MailerPort;
    new AuthMailBridge(mailer).onModuleInit();

    await registered.handlers?.sendVerification({ to: RECIPIENT, url: "https://kessel.example/api/auth/verify-email?token=secret" });

    expect(warn).toHaveBeenCalledWith("Email non envoyé : type=verify-email erreur=Error code=EENVELOPE");
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret|someone/);
  });
});

describe("AuthMailBridge : langue", () => {
  afterEach(() => vi.restoreAllMocks());

  function bridgeWithSender(): { send: ReturnType<typeof vi.fn> } {
    const send = vi.fn().mockResolvedValue(undefined);
    new AuthMailBridge({ send } as unknown as MailerPort).onModuleInit();
    return { send };
  }

  it("envoie la réinitialisation en anglais quand la requête était en anglais", async () => {
    const { send } = bridgeWithSender();

    await registered.handlers?.sendReset({ to: RECIPIENT, url: "https://kessel.example/r", locale: "en" });

    expect(send.mock.calls[0][0].subject).toBe("Reset your password");
  });

  it("envoie la vérification en anglais quand la requête était en anglais", async () => {
    const { send } = bridgeWithSender();

    await registered.handlers?.sendVerification({ to: RECIPIENT, url: "https://kessel.example/v", locale: "en" });

    expect(send.mock.calls[0][0].subject).toBe("Confirm your email address");
  });

  it("envoie en français sans langue", async () => {
    const { send } = bridgeWithSender();

    await registered.handlers?.sendVerification({ to: RECIPIENT, url: "https://kessel.example/v" });
    await registered.handlers?.sendReset({ to: RECIPIENT, url: "https://kessel.example/r", locale: "fr" });

    expect(send.mock.calls[0][0].subject).toBe("Confirmez votre adresse email");
    expect(send.mock.calls[1][0].subject).toBe("Réinitialisez votre mot de passe");
  });
});
