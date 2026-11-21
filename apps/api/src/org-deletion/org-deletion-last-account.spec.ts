import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import { cookieFrom, TEST_PASSWORD, type TestApp } from "../test-helpers/time-fixtures";
import { downloadFreshExport, orgIdOf, orgNameOf, postDeletion } from "./deletion-fixtures";

// Suppression du dernier compte d'une instance fermée (RGPD-02, D-02, T-04-76) : le code d'installation est
// réarmé tout de suite et écrit dans les journaux. Base neuve, un seul boot `signupMode: "closed"`.

const BOOT_TIMEOUT_MS = 180_000;
const SIGNUP = "/api/auth/sign-up/email";
const CODE_LOG = /Code d'installation : ([A-Z0-9]{4}-[A-Z0-9]{4})\./;

describe("suppression du dernier compte d'une instance fermée : réarmement du code d'installation", () => {
  let app: TestApp;
  let logSpy: ReturnType<typeof vi.spyOn>;

  const installCodeLines = (): string[] =>
    logSpy.mock.calls.map((args) => String(args[0])).filter((line) => line.includes("Code d'installation :"));
  const signupWithCode = (email: string, installCode: string) =>
    fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ acceptTerms: true, email, password: TEST_PASSWORD, name: "Premier", installCode }),
    });
  const signupConfig = async (): Promise<{ firstAccount: boolean }> =>
    (await (await fetch(`${app.baseUrl}/api/public/signup-config`)).json()) as { firstAccount: boolean };

  beforeAll(async () => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    app = await bootTestApp({ signupMode: "closed", disableThrottle: true });
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    logSpy?.mockRestore();
    await app?.stop();
  });

  it("le premier compte supprimé, une nouvelle ligne « Code d'installation » est journalisée et le premier compte est de nouveau possible", async () => {
    expect(installCodeLines()).toHaveLength(1);
    const firstCode = CODE_LOG.exec(installCodeLines()[0])![1];
    const created = await signupWithCode("premier@kessel.example", firstCode);
    expect(created.status).toBe(200);
    const cookie = cookieFrom(created);
    const userId = ((await created.json()) as { user: { id: string } }).user.id;
    expect((await signupConfig()).firstAccount).toBe(false);
    const orgId = await orgIdOf(app, userId);
    await downloadFreshExport(app, cookie);

    const res = await postDeletion(app, cookie, {
      password: TEST_PASSWORD,
      orgName: await orgNameOf(app, orgId),
      keepInvoices: true,
    });

    expect(res.status).toBe(204);
    const lines = installCodeLines();
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("Kessel : aucun compte n'existe.");
    const newCode = CODE_LOG.exec(lines[1])![1];
    expect(newCode).not.toBe(firstCode);
    expect((await signupConfig()).firstAccount).toBe(true);
    const again = await signupWithCode("second@kessel.example", newCode);
    expect(again.status).toBe(200);
  });
});
