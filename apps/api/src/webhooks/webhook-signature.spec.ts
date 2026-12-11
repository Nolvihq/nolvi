import { createHmac, timingSafeEqual } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signWebhookPayload } from "./webhook-signature";

// webhook-signature.spec.ts — INT-04 : signature V2 des webhooks sortants (unitaire, sans DB ni réseau).
//
// Vecteurs épinglés (calculés avec Node crypto et Python hmac, identiques) : le plan 02.1-09 les
// recopie dans la documentation du récepteur. V2 signe `<horodatage>.<événement>.<corps>` : l'événement est la valeur de
// X-Nolvi-Event (décision d'Anis du 2026-12-07, MD-02), pour qu'on ne puisse pas rejouer un corps sous un autre nom.

const SECRET = "nolvi_test_secret";
const TIMESTAMP = "1733568000000";
const EVENT = "deal.created";
const BODY = '{"event":"deal.created"}';
const LEGACY_VECTOR = "sha256=d6e2d43b9067465e5d03575bff07c636685721513c12666b8749a8d66deefb69";
const V2_VECTOR = "sha256=786413c677038c42551d865e53c43e79674299460f5ff9aadc982e7109253495";

const MINUTE_MS = 60 * 1000;

/**
 * Vérificateur côté récepteur, écrit exactement comme dans la documentation : cette fonction est
 * recopiée dans docs/api/README.md par le plan 02.1-09.
 * Tolérance de 5 minutes sur l'horodatage (millisecondes Unix), comparaison à temps constant.
 */
function verifyNolviSignatureV2(
  rawBody: string,
  timestamp: string | undefined,
  event: string | undefined,
  signature: string | undefined,
  secret: string,
  nowMs: number,
): boolean {
  const TOLERANCE_MS = 5 * 60 * 1000;
  if (!timestamp || !event || !signature) return false;
  if (Math.abs(nowMs - Number(timestamp)) > TOLERANCE_MS) return false;

  const expected = "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${event}.${rawBody}`).digest("hex");
  const received = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (received.length !== wanted.length) return false;
  return timingSafeEqual(received, wanted);
}

describe("signWebhookPayload (INT-04, unitaire)", () => {
  it("retourne les vecteurs épinglés pour le secret, l'horodatage et le corps de référence", () => {
    const signatures = signWebhookPayload(SECRET, TIMESTAMP, EVENT, BODY);

    expect(signatures.legacy).toBe(LEGACY_VECTOR);
    expect(signatures.v2).toBe(V2_VECTOR);
  });

  it("lie l'événement au corps dans V2 : un autre événement donne une autre signature, legacy inchangée", () => {
    const a = signWebhookPayload(SECRET, TIMESTAMP, "deal.created", BODY);
    const b = signWebhookPayload(SECRET, TIMESTAMP, "payment.received", BODY);

    expect(a.v2).not.toBe(b.v2);
    expect(b.v2).toBe("sha256=79320aa5ba41979144e472dd6fafd6f1536f1e707639932e7980b031e23f34a1");
    expect(a.legacy).toBe(b.legacy);
  });

  it("garde la valeur historique de X-Nolvi-Signature : sha256=HMAC(secret, corps), sans horodatage", () => {
    const bodies = ["", "{}", BODY, '{"title":"Éàü 🔑","n":1}', "x".repeat(10_000)];

    for (const body of bodies) {
      const historique = "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex");
      expect(signWebhookPayload(SECRET, TIMESTAMP, EVENT, body).legacy).toBe(historique);
    }
  });

  it("lie l'horodatage au corps dans V2 : un autre horodatage donne une autre signature, legacy inchangée", () => {
    const a = signWebhookPayload(SECRET, "1733568000000", EVENT, BODY);
    const b = signWebhookPayload(SECRET, "1733568000001", EVENT, BODY);

    expect(a.v2).not.toBe(b.v2);
    expect(a.legacy).toBe(b.legacy);
  });
});

describe("verifyNolviSignatureV2 (vérificateur documenté, vecteurs épinglés)", () => {
  const ts = Number(TIMESTAMP);

  it("accepte une livraison authentique", () => {
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, EVENT, V2_VECTOR, SECRET, ts + 1000)).toBe(true);
  });

  it("rejette un corps modifié d'un seul caractère", () => {
    const corps = '{"event":"deal.createx"}';

    expect(verifyNolviSignatureV2(corps, TIMESTAMP, EVENT, V2_VECTOR, SECRET, ts + 1000)).toBe(false);
  });

  it("rejette un événement relabellisé : le même corps sous un autre X-Nolvi-Event", () => {
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, "payment.received", V2_VECTOR, SECRET, ts + 1000)).toBe(false);
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, undefined, V2_VECTOR, SECRET, ts + 1000)).toBe(false);
  });

  it("rejette un horodatage modifié de 1", () => {
    expect(verifyNolviSignatureV2(BODY, String(ts + 1), EVENT, V2_VECTOR, SECRET, ts + 1000)).toBe(false);
  });

  it("rejette un horodatage plus vieux que 5 minutes et accepte 4 minutes", () => {
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, EVENT, V2_VECTOR, SECRET, ts + 5 * MINUTE_MS + 1)).toBe(false);
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, EVENT, V2_VECTOR, SECRET, ts + 4 * MINUTE_MS)).toBe(true);
  });

  it("rejette quand la signature ou l'horodatage manque", () => {
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, EVENT, undefined, SECRET, ts + 1000)).toBe(false);
    expect(verifyNolviSignatureV2(BODY, undefined, EVENT, V2_VECTOR, SECRET, ts + 1000)).toBe(false);
  });

  it("rejette la valeur legacy passée comme signature V2", () => {
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, EVENT, LEGACY_VECTOR, SECRET, ts + 1000)).toBe(false);
  });

  it("rejette sans lever une signature de longueur différente", () => {
    expect(() => verifyNolviSignatureV2(BODY, TIMESTAMP, EVENT, "sha256=abc", SECRET, ts + 1000)).not.toThrow();
    expect(verifyNolviSignatureV2(BODY, TIMESTAMP, EVENT, "sha256=abc", SECRET, ts + 1000)).toBe(false);
  });
});
