import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// Options de mode du harnais (plan 04-02) : un seul boot, mode fermé avec SMTP configuré.

describe("harnais de test : bootTestApp({ signupMode: 'closed', smtp: true })", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;

  beforeAll(async () => {
    app = await bootTestApp({ signupMode: "closed", smtp: true });
  });

  afterAll(async () => {
    await app.stop();
  });

  it("pose SIGNUP_MODE, SMTP_HOST et MAIL_FROM pendant la vie de l'app", () => {
    expect(process.env.SIGNUP_MODE).toBe("closed");
    expect(process.env.SMTP_HOST).toBe("smtp.kessel.test");
    expect(process.env.MAIL_FROM).toBe("kessel@example.com");
  });
});
