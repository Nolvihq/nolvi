import { createHmac, timingSafeEqual } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signWebhookPayload } from "./webhook-signature";

// webhook-signature.spec.ts — INT-04 : signature V2 des webhooks sortants (unitaire, sans DB ni réseau).
//
// Vecteurs épinglés (calculés avec Node crypto et Python hmac, identiques) : le plan 02.1-09 les
// recopie dans la documentation du récepteur.

const SECRET = "nolvi_test_secret";
const TIMESTAMP = "1733568000000";
const BODY = '{"event":"deal.created"}';
const LEGACY_VECTOR = "sha256=d6e2d43b9067465e5d03575bff07c636685721513c12666b8749a8d66deefb69";
const V2_VECTOR = "sha256=2abf370890590fdb643e68f75295963485c096f70f4edc8d94153e5021501453";

const MINUTE_MS = 60 * 1000;

/**
 * Vérificateur côté récepteur, écrit exactement comme dans la documentation : cette fonction est
 * recopiée dans docs/api/README.md par le plan 02.1-09.
 * Tolérance de 5 minutes sur l'horodatage (millisecondes Unix), comparaison à temps constant.
 */
function verifyNolviSignatureV2(
  rawBody: string,
  timestamp: string | undefined,
  signature: string | undefined,
  secret: string,
  nowMs: number,
): boolean {
  const TOLERANCE_MS = 5 * 60 * 1000;
  if (!timestamp || !signature) return false;
  if (Math.abs(nowMs - Number(timestamp)) > TOLERANCE_MS) return false;

  const expected = "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const received = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (received.length !== wanted.length) return false;
  return timingSafeEqual(received, wanted);
}

describe("signWebhookPayload (INT-04, unitaire)", () => {
  it("retourne les vecteurs épinglés pour le secret, l'horodatage et le corps de référence", () => {
    const signatures = signWebhookPayload(SECRET, TIMESTAMP, BODY);

    expect(signatures.legacy).toBe(LEGACY_VECTOR);
    expect(signatures.v2).toBe(V2_VECTOR);
  });

  it("garde la valeur historique de X-Nolvi-Signature : sha256=HMAC(secret, corps), sans horodatage", () => {
    const bodies = ["", "{}", BODY, '{"title":"Éàü 🔑","n":1}', "x".repeat(10_000)];

    for (const body of bodies) {
      const historique = "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex");
      expect(signWebhookPayload(SECRET, TIMESTAMP, body).legacy).toBe(historique);
    }
  });

  it("lie l'horodatage au corps dans V2 : un autre horodatage donne une autre signature, legacy inchangée", () => {
    const a = signWebhookPayload(SECRET, "1733568000000", BODY);
    const b = signWebhookPayload(SECRET, "1733568000001", BODY);

    expect(a.v2).not.toBe(b.v2);
    expect(a.legacy).toBe(b.legacy);
  });
});

describe("verifyNolviSignatureV2 (vérificateur documenté, vecteurs épinglés)", () => {
  const ts = Number(TIMESTAMP);

  it("accepte une livraison authentique", () => {
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, V2_VECTOR, SECRET, ts + 1000)).toBe(true);
  });

  it("rejette un corps modifié d'un seul caractère", () => {
    const corps = '{"event":"deal.createx"}';

    expect(verifyNolviSignatureV2(corps, TIMESTAMP, V2_VECTOR, SECRET, ts + 1000)).toBe(false);
  });

  it("rejette un horodatage modifié de 1", () => {
    expect(verifyNolviSignatureV2(BODY, String(ts + 1), V2_VECTOR, SECRET, ts + 1000)).toBe(false);
  });

  it("rejette un horodatage plus vieux que 5 minutes et accepte 4 minutes", () => {
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, V2_VECTOR, SECRET, ts + 5 * MINUTE_MS + 1)).toBe(false);
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, V2_VECTOR, SECRET, ts + 4 * MINUTE_MS)).toBe(true);
  });

  it("rejette quand la signature ou l'horodatage manque", () => {
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, undefined, SECRET, ts + 1000)).toBe(false);
    expect(verifyNolviSignatureV2(BODY, undefined, V2_VECTOR, SECRET, ts + 1000)).toBe(false);
  });

  it("rejette la valeur legacy passée comme signature V2", () => {
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, LEGACY_VECTOR, SECRET, ts + 1000)).toBe(false);
  });

  it("rejette sans lever une signature de longueur différente", () => {
    expect(() => verifyNolviSignatureV2(BODY, TIMESTAMP, "sha256=abc", SECRET, ts + 1000)).not.toThrow();
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, "sha256=abc", SECRET, ts + 1000)).toBe(false);
  });
});
