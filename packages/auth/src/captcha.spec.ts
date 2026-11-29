import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { solveChallenge, type Challenge, type Solution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import {
  ALTCHA_CHALLENGE_TTL_SECONDS,
  createAltchaChallenge,
  deriveAltchaSecret,
  resetAltchaReplayStore,
  verifyAltchaPayload,
} from "./captcha";

const SECRET = deriveAltchaSecret("test-secret-not-for-prod-min32-padding");
const OTHER_SECRET = deriveAltchaSecret("another-secret-not-for-prod-min32-pad");
const MS_PER_SECOND = 1000;

// Encodage constaté dans node_modules/altcha@3.5.0/dist/main/altcha.js (fonction verify du widget, challenge
// v2) : btoa(JSON.stringify({ challenge: { parameters, signature }, solution })). Le `codeChallenge` éventuel
// n'est pas renvoyé. C'est le format que verifyAltchaPayload doit accepter (hypothèse A4 de la recherche).
function encodeLikeWidget(challenge: Challenge, solution: Solution): string {
  return btoa(
    JSON.stringify({
      challenge: { parameters: challenge.parameters, signature: challenge.signature },
      solution,
    }),
  );
}

async function solved(now: Date, secret = SECRET): Promise<{ challenge: Challenge; solution: Solution; payload: string }> {
  const challenge = (await createAltchaChallenge(secret, now)) as Challenge;
  // Le solveur d'altcha-lib est celui que le widget exécute dans ses Web Workers.
  const solution = await solveChallenge({ challenge, deriveKey });
  if (solution === null) throw new Error("défi non résolu dans le délai");
  return { challenge, solution, payload: encodeLikeWidget(challenge, solution) };
}

describe("deriveAltchaSecret", () => {
  it("dérive HMAC-SHA256(secret, 'altcha') en hexadécimal, distinct du secret d'origine", () => {
    const base = "test-secret-not-for-prod-min32-padding";

    const derived = deriveAltchaSecret(base);

    expect(derived).toBe(createHmac("sha256", base).update("altcha").digest("hex"));
    expect(derived).not.toBe(base);
  });

  it("refuse un secret vide", () => {
    expect(() => deriveAltchaSecret("")).toThrow();
  });
});

describe("createAltchaChallenge", () => {
  it("signe un défi PBKDF2 qui expire 5 minutes plus tard", async () => {
    const now = new Date();

    const challenge = (await createAltchaChallenge(SECRET, now)) as Challenge;

    expect(challenge.signature).toMatch(/^[0-9a-f]+$/);
    expect(challenge.parameters.algorithm).toBe("PBKDF2/SHA-256");
    expect(challenge.parameters.expiresAt).toBe(
      Math.floor(now.getTime() / MS_PER_SECOND) + ALTCHA_CHALLENGE_TTL_SECONDS,
    );
    expect(ALTCHA_CHALLENGE_TTL_SECONDS).toBe(300);
  });

  it("ne livre pas la réponse : aucun compteur ni clé dérivée dans le défi", async () => {
    const challenge = (await createAltchaChallenge(SECRET, new Date())) as Challenge;

    expect(JSON.stringify(challenge)).not.toContain("derivedKey");
    expect(challenge.parameters.keySignature).toBeUndefined();
  });
});

describe("verifyAltchaPayload", () => {
  beforeEach(() => resetAltchaReplayStore());

  it("accepte la charge utile du widget altcha@3.5.0 pour un défi résolu par le solveur d'altcha-lib", async () => {
    const now = new Date();
    const { payload } = await solved(now);

    expect(await verifyAltchaPayload(payload, SECRET, now)).toBe(true);
  });

  it("refuse le rejeu de la même charge utile", async () => {
    const now = new Date();
    const { payload } = await solved(now);
    expect(await verifyAltchaPayload(payload, SECRET, now)).toBe(true);

    expect(await verifyAltchaPayload(payload, SECRET, now)).toBe(false);
  });

  it("refuse deux vérifications simultanées de la même charge : une seule passe", async () => {
    const now = new Date();
    const { payload } = await solved(now);

    const results = await Promise.all([
      verifyAltchaPayload(payload, SECRET, now),
      verifyAltchaPayload(payload, SECRET, now),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("refuse une charge dont le compteur est altéré", async () => {
    const now = new Date();
    const { challenge, solution } = await solved(now);
    const tampered = encodeLikeWidget(challenge, { ...solution, counter: solution.counter + 1 });

    expect(await verifyAltchaPayload(tampered, SECRET, now)).toBe(false);
  });

  it("refuse une charge dont la clé dérivée est altérée", async () => {
    const now = new Date();
    const { challenge, solution } = await solved(now);
    const tampered = encodeLikeWidget(challenge, { ...solution, derivedKey: "00".repeat(32) });

    expect(await verifyAltchaPayload(tampered, SECRET, now)).toBe(false);
  });

  it("refuse un défi dont les paramètres sont altérés (signature HMAC)", async () => {
    const now = new Date();
    const { challenge, solution } = await solved(now);
    const forged: Challenge = {
      ...challenge,
      parameters: { ...challenge.parameters, keyPrefix: "0" },
    };

    expect(await verifyAltchaPayload(encodeLikeWidget(forged, solution), SECRET, now)).toBe(false);
  });

  it("refuse un défi signé avec un autre secret", async () => {
    const now = new Date();
    const { payload } = await solved(now, OTHER_SECRET);

    expect(await verifyAltchaPayload(payload, SECRET, now)).toBe(false);
  });

  it("refuse une charge dont l'horloge dépasse l'expiration du défi", async () => {
    const now = new Date();
    const { payload } = await solved(now);
    const afterExpiry = new Date(now.getTime() + (ALTCHA_CHALLENGE_TTL_SECONDS + 1) * MS_PER_SECOND);

    expect(await verifyAltchaPayload(payload, SECRET, afterExpiry)).toBe(false);
  });

  it("ne mémorise pas une charge refusée : la bonne charge passe encore ensuite", async () => {
    const now = new Date();
    const { challenge, solution, payload } = await solved(now);
    const tampered = encodeLikeWidget(challenge, { ...solution, counter: solution.counter + 1 });
    expect(await verifyAltchaPayload(tampered, SECRET, now)).toBe(false);

    expect(await verifyAltchaPayload(payload, SECRET, now)).toBe(true);
  });

  it("échec fermé quand le registre de rejeu est plein de signatures encore valides : rien n'est évincé", async () => {
    const t0 = new Date();
    const later = new Date(t0.getTime() + 100 * MS_PER_SECOND);
    const afterFirstExpiry = new Date(t0.getTime() + (ALTCHA_CHALLENGE_TTL_SECONDS + 1) * MS_PER_SECOND);
    const first = await solved(t0);
    const second = await solved(t0);
    const third = await solved(later);
    const limit = 2;
    expect(await verifyAltchaPayload(first.payload, SECRET, t0, limit)).toBe(true);
    expect(await verifyAltchaPayload(second.payload, SECRET, t0, limit)).toBe(true);

    expect(await verifyAltchaPayload(third.payload, SECRET, later, limit)).toBe(false);
    // La charge refusée n'a rien évincé : les deux premières restent des rejeux.
    expect(await verifyAltchaPayload(first.payload, SECRET, later, limit)).toBe(false);
    expect(await verifyAltchaPayload(second.payload, SECRET, later, limit)).toBe(false);
    // Les entrées expirées sont purgées, la place revient et la charge refusée passe.
    expect(await verifyAltchaPayload(third.payload, SECRET, afterFirstExpiry, limit)).toBe(true);
  });

  it.each([
    ["non base64", "%%%pas-du-base64%%%"],
    ["base64 d'un texte non JSON", btoa("pas du json")],
    ["JSON qui n'est pas un objet", btoa("[1,2,3]")],
    ["objet sans défi ni solution", btoa("{}")],
    ["charge de test du widget (test: true)", btoa(JSON.stringify({ challenge: null, solution: null, test: true }))],
    ["chaîne vide", ""],
    ["charge démesurée", "A".repeat(100_000)],
  ])("refuse une charge %s", async (_label, payload) => {
    expect(await verifyAltchaPayload(payload, SECRET, new Date())).toBe(false);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["un nombre", 42],
    ["un objet", { challenge: {}, solution: {} }],
  ])("refuse une charge qui est %s", async (_label, payload) => {
    expect(await verifyAltchaPayload(payload, SECRET, new Date())).toBe(false);
  });

  it("refuse un défi sans expiration (jamais émis par createAltchaChallenge)", async () => {
    const now = new Date();
    const { challenge, solution } = await solved(now);
    const { expiresAt: _expiresAt, ...withoutExpiry } = challenge.parameters;
    const forged: Challenge = { ...challenge, parameters: withoutExpiry };

    expect(await verifyAltchaPayload(encodeLikeWidget(forged, solution), SECRET, now)).toBe(false);
  });
});
