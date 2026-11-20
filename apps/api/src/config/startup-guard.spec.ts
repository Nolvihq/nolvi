import { describe, expect, it } from "vitest";
import { assertStartupConfig, StartupConfigError } from "./startup-guard";

const OPEN_WITHOUT_SMTP =
  "SIGNUP_MODE=open exige un serveur SMTP : renseignez SMTP_HOST ou passez SIGNUP_MODE=closed.";

describe("assertStartupConfig (D-03)", () => {
  it("refuse le mode ouvert sans SMTP_HOST avec le message de l'UI-SPEC", () => {
    expect(() => assertStartupConfig({ SIGNUP_MODE: "open" })).toThrow(StartupConfigError);
    expect(() => assertStartupConfig({ SIGNUP_MODE: "open" })).toThrow(OPEN_WITHOUT_SMTP);
  });

  it("refuse le mode ouvert quand SMTP_HOST est blanc ou vide", () => {
    expect(() => assertStartupConfig({ SIGNUP_MODE: "open", SMTP_HOST: "  " })).toThrow(OPEN_WITHOUT_SMTP);
    expect(() => assertStartupConfig({ SIGNUP_MODE: "open", SMTP_HOST: "" })).toThrow(OPEN_WITHOUT_SMTP);
  });

  it("accepte le mode ouvert avec un serveur SMTP", () => {
    expect(() => assertStartupConfig({ SIGNUP_MODE: "open", SMTP_HOST: "smtp.ex.fr" })).not.toThrow();
  });

  it("accepte le mode fermé sans SMTP, explicite ou par défaut", () => {
    expect(() => assertStartupConfig({ SIGNUP_MODE: "closed" })).not.toThrow();
    expect(() => assertStartupConfig({})).not.toThrow();
  });
});
