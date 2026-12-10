import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ED25519_SIGNATURE_BYTES,
  LICENSE_KID_PATTERN,
  LICENSE_CLOCK_SKEW_MS,
  MAX_LICENSE_FEATURES,
  MAX_LICENSE_KEY_LENGTH,
  MAX_LICENSE_SUBJECT_LENGTH,
  verifyLicenseKey,
  type LicenseRejectReason,
} from "./license-key";
import { PRODUCTION_PUBLIC_KEYS } from "./public-keys";

// Matrice de refus de la clé de licence (D6, D7). Les paires Ed25519 sont éphémères et les jetons construits à
// l'exécution : aucun jeton, aucune clé privée ni PEM littéral dans le dépôt (gitleaks).

const KID = "spec-kid";
const NOW = new Date("2026-06-01T12:00:00.000Z");
const NOW_S = NOW.getTime() / 1000;
const SKEW_S = LICENSE_CLOCK_SKEW_MS / 1000;
const ONE_DAY_S = 86_400;
const FUZZ_CASES = 200;

type Fields = Record<string, unknown>;

interface Signer {
  readonly privateKey: KeyObject;
  readonly publicKeys: Record<string, string>;
}

function newSigner(kid = KID): Signer {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { privateKey, publicKeys: { [kid]: publicKey.export({ type: "spki", format: "der" }).toString("base64") } };
}

function encode(value: unknown): string {
  return Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
}

interface TokenParts {
  /** Une valeur `undefined` retire le champ ; une chaîne remplace tout l'objet par du texte brut (non JSON). */
  readonly header?: Fields | string;
  readonly payload?: Fields | string;
  readonly signer?: Signer;
  readonly trimSignatureTo?: number;
}

function defaultPayload(): Fields {
  return { v: 1, iss: "nolvi", sub: "Acme", iat: NOW_S - 3600, exp: NOW_S + ONE_DAY_S, features: [] };
}

function buildToken(signer: Signer, { header, payload, trimSignatureTo }: TokenParts = {}): string {
  const headerValue = typeof header === "string" ? header : { alg: "EdDSA", kid: KID, ...header };
  const payloadValue = typeof payload === "string" ? payload : { ...defaultPayload(), ...payload };
  const signingInput = `${encode(headerValue)}.${encode(payloadValue)}`;
  const signature = sign(null, Buffer.from(signingInput), signer.privateKey);
  return `${signingInput}.${(trimSignatureTo === undefined ? signature : signature.subarray(0, trimSignatureTo)).toString("base64url")}`;
}

function refusal(token: string, signer: Signer, now: Date = NOW): LicenseRejectReason | "ok" {
  const check = verifyLicenseKey(token, { publicKeys: signer.publicKeys, now });
  return check.ok ? "ok" : check.reason;
}

function replaceSegment(token: string, index: number, replacement: string): string {
  const segments = token.split(".");
  segments[index] = replacement;
  return segments.join(".");
}

describe("verifyLicenseKey : clé valide", () => {
  it("accepte une clé bien formée et mappe client, dates et fonctionnalités", () => {
    const signer = newSigner();
    const token = buildToken(signer, { header: { typ: "JWT" }, payload: { sub: "Acme SAS", features: ["sso", "audit-log"] } });

    const check = verifyLicenseKey(token, { publicKeys: signer.publicKeys, now: NOW });

    expect(check).toEqual({
      ok: true,
      license: {
        kid: KID,
        customer: "Acme SAS",
        issuedAt: new Date((NOW_S - 3600) * 1000),
        expiresAt: new Date((NOW_S + ONE_DAY_S) * 1000),
        features: ["sso", "audit-log"],
      },
    });
  });

  it("rend une licence figée, avec une liste de fonctionnalités figée : ee/ ne peut pas la modifier", () => {
    const signer = newSigner();
    const token = buildToken(signer, { payload: { features: ["sso"] } });

    const check = verifyLicenseKey(token, { publicKeys: signer.publicKeys, now: NOW });

    if (!check.ok) throw new Error("la clé aurait dû être acceptée");
    const { license } = check;
    expect(Object.isFrozen(license)).toBe(true);
    expect(Object.isFrozen(license.features)).toBe(true);
    expect(() => (license as { customer: string }).customer = "autre").toThrow(TypeError);
    expect(() => (license.features as string[]).push("payant")).toThrow(TypeError);
    expect(license.features).toEqual(["sso"]);
  });

  it("accepte exactement MAX_LICENSE_FEATURES fonctionnalités et un client de MAX_LICENSE_SUBJECT_LENGTH caractères", () => {
    const signer = newSigner();
    const features = Array.from({ length: MAX_LICENSE_FEATURES }, (_, index) => `feature-${index}`);
    const token = buildToken(signer, { payload: { features, sub: "a".repeat(MAX_LICENSE_SUBJECT_LENGTH) } });

    expect(refusal(token, signer)).toBe("ok");
  });

  it("n'écarte pas comme trop longue la plus grosse clé que le schéma autorise", () => {
    // Pire cas du schéma en JSON compact : client de 200 caractères de contrôle (échappés en six octets chacun), 64 fonctionnalités
    // de 64 caractères, dates au maximum, kid de 32 caractères et en-tête avec typ.
    const signer = newSigner("k".repeat(32));
    const features = Array.from({ length: MAX_LICENSE_FEATURES }, () => "a".repeat(64));
    const token = buildToken(signer, {
      header: { kid: "k".repeat(32), typ: "JWT" },
      payload: { sub: "\u0001".repeat(MAX_LICENSE_SUBJECT_LENGTH), features, exp: 8_640_000_000_000 },
    });

    expect(token.length).toBeGreaterThan(4096);
    expect(token.length).toBeLessThanOrEqual(MAX_LICENSE_KEY_LENGTH);
    expect(refusal(token, signer)).toBe("ok");
  });
});

describe("verifyLicenseKey : too-long et malformed", () => {
  it("refuse une clé plus longue que MAX_LICENSE_KEY_LENGTH avant tout décodage", () => {
    const signer = newSigner();
    expect(refusal("a".repeat(MAX_LICENSE_KEY_LENGTH + 1), signer)).toBe("too-long");
  });

  it("refuse la chaîne vide", () => {
    expect(refusal("", newSigner())).toBe("malformed");
  });

  it.each([
    ["deux segments", (t: string) => t.split(".").slice(0, 2).join(".")],
    ["quatre segments", (t: string) => `${t}.${t.split(".")[2]}`],
    ["un segment vide", (t: string) => replaceSegment(t, 1, "")],
    ["un « + » dans un segment", (t: string) => replaceSegment(t, 0, `${t.split(".")[0]!.slice(1)}+`)],
    ["un « / » dans un segment", (t: string) => replaceSegment(t, 1, `${t.split(".")[1]!.slice(1)}/`)],
    ["un « = » de bourrage", (t: string) => replaceSegment(t, 2, `${t.split(".")[2]}=`)],
    ["une espace dans un segment", (t: string) => replaceSegment(t, 0, `${t.split(".")[0]!.slice(1)} `)],
  ])("refuse %s", (_label, mutate) => {
    const signer = newSigner();
    expect(refusal(mutate(buildToken(signer)), signer)).toBe("malformed");
  });

  it("refuse une signature non canonique qui décode pourtant vers les mêmes 64 octets", () => {
    const signer = newSigner();
    const token = buildToken(signer);
    const signature = token.split(".")[2]!;
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    // Les 4 derniers bits du dernier caractère sont du bourrage : changer le bit de poids faible garde les mêmes octets.
    const flipped = `${signature.slice(0, -1)}${alphabet[alphabet.indexOf(signature.slice(-1)) ^ 1]}`;
    expect(Buffer.from(flipped, "base64url").equals(Buffer.from(signature, "base64url"))).toBe(true);
    expect(flipped).not.toBe(signature);

    expect(refusal(replaceSegment(token, 2, flipped), signer)).toBe("malformed");
  });
});

describe("verifyLicenseKey : header et alg", () => {
  it.each([
    ["un en-tête qui n'est pas du JSON", "ceci n'est pas du json"],
    ["un en-tête JSON null", "null"],
    ["un en-tête JSON tableau", "[1,2]"],
    ["un en-tête avec un champ crit", { crit: ["exp"] }],
  ])("refuse %s", (_label, header) => {
    const signer = newSigner();
    expect(refusal(buildToken(signer, { header }), signer)).toBe("header");
  });

  it.each([
    ["none", { alg: "none" }],
    ["HS256", { alg: "HS256" }],
    ["eddsa en minuscules", { alg: "eddsa" }],
    ["absent", { alg: undefined }],
  ])("refuse un alg %s", (_label, header) => {
    const signer = newSigner();
    expect(refusal(buildToken(signer, { header }), signer)).toBe("alg");
  });
});

describe("verifyLicenseKey : kid et clé de table", () => {
  it.each([
    ["absent", { kid: undefined }],
    ["absent de la table", { kid: "other-kid" }],
    ["qui n'est pas une chaîne", { kid: 12 }],
    ["hors du motif (../x)", { kid: "../x" }],
    ["__proto__", { kid: "__proto__" }],
  ])("refuse un kid %s", (_label, header) => {
    const signer = newSigner();
    const publicKeys = { ...signer.publicKeys, "../x": signer.publicKeys[KID]! };
    const token = buildToken(signer, { header });

    const check = verifyLicenseKey(token, { publicKeys, now: NOW });

    expect(check).toEqual({ ok: false, reason: "unknown-kid" });
  });

  it("refuse une entrée de table qui n'est pas du SPKI base64 valide", () => {
    const signer = newSigner();
    const token = buildToken(signer);

    const check = verifyLicenseKey(token, { publicKeys: { [KID]: "pas du base64 SPKI !!" }, now: NOW });

    expect(check).toEqual({ ok: false, reason: "unknown-kid" });
  });

  it("refuse une entrée de table qui est une clé X25519", () => {
    const signer = newSigner();
    const token = buildToken(signer);
    const x25519 = generateKeyPairSync("x25519").publicKey.export({ type: "spki", format: "der" }).toString("base64");

    const check = verifyLicenseKey(token, { publicKeys: { [KID]: x25519 }, now: NOW });

    expect(check).toEqual({ ok: false, reason: "unknown-kid" });
  });

  it("refuse une clé signée par une autre paire que celles de PRODUCTION_PUBLIC_KEYS", () => {
    const signer = newSigner();

    const check = verifyLicenseKey(buildToken(signer), { publicKeys: PRODUCTION_PUBLIC_KEYS, now: NOW });

    expect(check).toEqual({ ok: false, reason: "unknown-kid" });
  });

  it("chaque clé de PRODUCTION_PUBLIC_KEYS est une clé publique Ed25519 lisible sous un kid valide", () => {
    const entries = Object.entries(PRODUCTION_PUBLIC_KEYS);

    expect(entries.length).toBeGreaterThan(0);
    for (const [kid, spki] of entries) {
      expect(kid).toMatch(LICENSE_KID_PATTERN);
      const key = createPublicKey({ key: Buffer.from(spki, "base64"), format: "der", type: "spki" });
      expect(key.asymmetricKeyType, kid).toBe("ed25519");
    }
  });
});

describe("verifyLicenseKey : signature", () => {
  it("refuse une charge modifiée après la signature", () => {
    const signer = newSigner();
    const token = buildToken(signer);
    const forgedPayload = encode({ ...defaultPayload(), sub: "Autre client" });

    expect(refusal(replaceSegment(token, 1, forgedPayload), signer)).toBe("signature");
  });

  it(`refuse une signature de ${ED25519_SIGNATURE_BYTES - 1} octets`, () => {
    const signer = newSigner();
    expect(refusal(buildToken(signer, { trimSignatureTo: ED25519_SIGNATURE_BYTES - 1 }), signer)).toBe("signature");
  });

  it("refuse une signature faite par une autre clé Ed25519 sous le même kid", () => {
    const signer = newSigner();
    const forged = buildToken(newSigner());

    expect(refusal(forged, signer)).toBe("signature");
  });
});

describe("verifyLicenseKey : charge", () => {
  const tooManyFeatures = Array.from({ length: MAX_LICENSE_FEATURES + 1 }, (_, index) => `feature-${index}`);

  it.each([
    ["une charge qui n'est pas du JSON", "pas du json"],
    ["v à 2", { v: 2 }],
    ["un émetteur autre que nolvi", { iss: "other" }],
    ["un client vide", { sub: "" }],
    ["un client trop long", { sub: "a".repeat(MAX_LICENSE_SUBJECT_LENGTH + 1) }],
    ["un client qui est un nombre", { sub: 42 }],
    ["un iat décimal", { iat: NOW_S - 0.5 }],
    ["un iat en chaîne", { iat: String(NOW_S) }],
    ["un exp décimal", { exp: NOW_S + 0.5 }],
    ["un exp absent", { exp: undefined }],
    ["un exp hors de la plage des dates", { exp: 1e300 }],
    ["un exp égal à iat", { iat: NOW_S, exp: NOW_S }],
    ["un exp avant iat", { iat: NOW_S, exp: NOW_S - 1 }],
    ["des fonctionnalités qui ne sont pas un tableau", { features: "sso" }],
    ["une fonctionnalité qui n'est pas une chaîne", { features: [1] }],
    ["une fonctionnalité hors du motif", { features: ["Bad_Feature"] }],
    ["une fonctionnalité de 65 caractères", { features: ["a".repeat(65)] }],
    ["trop de fonctionnalités", { features: tooManyFeatures }],
  ])("refuse %s", (_label, payload) => {
    const signer = newSigner();
    expect(refusal(buildToken(signer, { payload }), signer)).toBe("payload");
  });
});

describe("verifyLicenseKey : fenêtre de validité et tolérance d'horloge (D7)", () => {
  const EXP_S = NOW_S + ONE_DAY_S;
  const claims = { iat: EXP_S - ONE_DAY_S, exp: EXP_S };

  it("refuse expired une clé échue depuis plus que la tolérance (1 ms de trop)", () => {
    const signer = newSigner();
    const now = new Date(EXP_S * 1000 + LICENSE_CLOCK_SKEW_MS + 1);
    expect(refusal(buildToken(signer, { payload: claims }), signer, now)).toBe("expired");
  });

  it("accepte une clé échue depuis un peu moins que la tolérance (1 s de marge)", () => {
    const signer = newSigner();
    const now = new Date(EXP_S * 1000 + LICENSE_CLOCK_SKEW_MS - 1000);
    expect(refusal(buildToken(signer, { payload: claims }), signer, now)).toBe("ok");
  });

  it("accepte une clé échue pile à la limite de tolérance", () => {
    const signer = newSigner();
    const now = new Date(EXP_S * 1000 + LICENSE_CLOCK_SKEW_MS);
    expect(refusal(buildToken(signer, { payload: claims }), signer, now)).toBe("ok");
  });

  it("refuse not-yet-valid une clé émise plus loin dans le futur que la tolérance", () => {
    const signer = newSigner();
    const payload = { iat: NOW_S + SKEW_S + 1, exp: NOW_S + ONE_DAY_S };
    expect(refusal(buildToken(signer, { payload }), signer)).toBe("not-yet-valid");
  });

  it("accepte une clé émise dans le futur à l'intérieur de la tolérance", () => {
    const signer = newSigner();
    const payload = { iat: NOW_S + SKEW_S, exp: NOW_S + ONE_DAY_S };
    expect(refusal(buildToken(signer, { payload }), signer)).toBe("ok");
  });

  it("refuse une horloge invalide (Invalid Date) au lieu d'accepter sans contrôle de date", () => {
    const signer = newSigner();
    const token = buildToken(signer, { payload: claims });
    expect(() => verifyLicenseKey(token, { publicKeys: signer.publicKeys, now: new Date(Number.NaN) })).not.toThrow();
    expect(refusal(token, signer, new Date(Number.NaN))).not.toBe("ok");
  });
});

describe("verifyLicenseKey : ne lève jamais (T-02.3-12)", () => {
  /** Générateur congruentiel linéaire : les entrées « étranges » sont reproductibles d'un passage à l'autre. */
  function seededRandom(seed: number): () => number {
    let state = seed;
    return () => {
      state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
      return state / 4_294_967_296;
    };
  }

  function oddInputs(): string[] {
    const random = seededRandom(7);
    const base64url = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const randomSegment = () => Array.from({ length: 1 + Math.floor(random() * 120) }, () => base64url[Math.floor(random() * 64)]).join("");
    const unicode = () => Array.from({ length: 1 + Math.floor(random() * 30) }, () => String.fromCodePoint(1 + Math.floor(random() * 0xd7ff))).join("");
    const fixed = ["", ".", "..", "...", "....", "a.b.c", "e30.e30.e30", "bnVsbA.bnVsbA.bnVsbA", "\u0000.\u0000.\u0000", "🙂.🙂.🙂", "__proto__.__proto__.__proto__"];
    const generated = Array.from({ length: FUZZ_CASES - fixed.length }, (_, index) => {
      if (index % 3 === 0) return unicode();
      if (index % 3 === 1) return `${randomSegment()}.${randomSegment()}.${randomSegment()}`;
      return `${unicode()}.${unicode()}.${unicode()}`;
    });
    return [...fixed, ...generated];
  }

  it(`${FUZZ_CASES} entrées étranges rendent un refus sans lever`, () => {
    const publicKeys = newSigner().publicKeys;
    const inputs = oddInputs();
    expect(inputs).toHaveLength(FUZZ_CASES);

    for (const input of inputs) {
      const check = verifyLicenseKey(input, { publicKeys, now: NOW });
      expect(check.ok, `entrée acceptée par erreur : ${JSON.stringify(input)}`).toBe(false);
    }
  });
});
