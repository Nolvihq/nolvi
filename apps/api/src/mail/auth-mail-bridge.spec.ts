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
