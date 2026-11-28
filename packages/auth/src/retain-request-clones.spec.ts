import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { setTimeout as sleep } from "node:timers/promises";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { retainRequestClones } from "./retain-request-clones";

// Reproduit le 500 intermittent de l'inscription : undici 6 (Node 22) annule le flux de la requête d'origine
// quand un clone jeté est collecté (https://github.com/nodejs/undici/issues/3353). Better-call clone la
// requête pour lire le corps (clone jeté), puis sign-up clone la requête d'origine pour sendVerificationEmail.
// Le GC majeur est forcé entre les deux par un hook `before` pour rendre le défaut déterministe.
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const SECRET = "retain-request-clones-spec-secret-0123456789";
const BASE_URL = "http://localhost:3000";
const EXPECTED_STATUS = 200;

const forceMajorGc: BetterAuthPlugin = {
  id: "spec-force-major-gc",
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === "/sign-up/email" || ctx.path === "/sign-in/email",
        handler: createAuthMiddleware(async () => {
          gc();
          await sleep(50);
        }),
      },
    ],
  },
};

function buildAuth(plugins: BetterAuthPlugin[], sentTo: string[]) {
  return betterAuth({
    secret: SECRET,
    baseURL: BASE_URL,
    logger: { disabled: true },
    emailAndPassword: { enabled: true },
    emailVerification: {
      sendOnSignUp: true,
      sendVerificationEmail: async ({ user }, request) => {
        // Même exposition que Kessel : le transport reçoit le clone de la requête d'origine.
        request?.clone();
        sentTo.push(user.email);
      },
    },
    plugins,
  });
}

function jsonPost(path: string, payload: unknown): Request {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return new Request(`${BASE_URL}/api/auth${path}`, {
    method: "POST",
    body,
    duplex: "half",
    headers: { "content-type": "application/json", origin: BASE_URL },
  } as RequestInit);
}

const signUp = (email: string) => jsonPost("/sign-up/email", { email, password: "motdepasse-solide-1", name: "Spec" });

describe("retainRequestClones", () => {
  // Better Auth journalise l'erreur 500 attendue du premier cas sur stderr, même avec logger désactivé.
  afterEach(() => vi.restoreAllMocks());

  // À supprimer avec le plugin : ce cas affirme le défaut d'undici, il n'a plus de raison d'être quand undici est corrigé.
  it("sans le plugin : le GC d'un clone jeté casse l'inscription (le défaut est bien reproduit)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sentTo: string[] = [];
    const auth = buildAuth([forceMajorGc], sentTo);

    const res = await auth.handler(signUp("sans-plugin@example.test"));

    expect(
      res.status,
      "undici ne reproduit plus le défaut du clone jeté : supprimer le plugin retainRequestClones et ce cas ensemble (04 IN-04)",
    ).toBe(500);
    expect(sentTo).toEqual([]);
  });

  it("avec le plugin : l'inscription aboutit malgré le GC et le mail part", async () => {
    const sentTo: string[] = [];
    const auth = buildAuth([retainRequestClones, forceMajorGc], sentTo);

    const res = await auth.handler(signUp("avec-plugin@example.test"));

    expect(res.status).toBe(EXPECTED_STATUS);
    expect(sentTo).toEqual(["avec-plugin@example.test"]);
  });

  it("avec le plugin : le corps lu par Better Auth est intact (inscription puis connexion)", async () => {
    const auth = buildAuth([retainRequestClones, forceMajorGc], []);
    const email = "parcours@example.test";

    const created = await auth.handler(signUp(email));
    const loggedIn = await auth.handler(jsonPost("/sign-in/email", { email, password: "motdepasse-solide-1" }));

    expect(created.status).toBe(EXPECTED_STATUS);
    const payload = (await created.json()) as { user: { email: string } };
    expect(payload.user.email).toBe(email);
    // Compte non vérifié : la connexion répond 200 sans session ou 403, mais jamais 500.
    expect(loggedIn.status).not.toBe(500);
  });

  it("clone() multiple : chaque clone garde un corps lisible et la requête d'origine reste utilisable", async () => {
    const request = new Request(`${BASE_URL}/x`, { method: "POST", body: '{"a":1}' });

    await retainRequestClones.onRequest(request);
    const first = request.clone();
    const second = request.clone();
    gc();
    await sleep(50);

    expect(await first.text()).toBe('{"a":1}');
    expect(await second.text()).toBe('{"a":1}');
    expect(await request.text()).toBe('{"a":1}');
  });

  it("deux passages sur la même requête n'empilent pas les enveloppes", async () => {
    const request = new Request(`${BASE_URL}/x`, { method: "POST", body: "{}" });

    await retainRequestClones.onRequest(request);
    const wrapped = request.clone;
    await retainRequestClones.onRequest(request);

    expect(request.clone).toBe(wrapped);
  });
});
