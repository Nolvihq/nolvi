import { createHmac } from "node:crypto";

// Signature des webhooks sortants (INT-04).
//
// Pourquoi V2 : X-Nolvi-Signature signe seulement le corps, donc une livraison capturée peut être
// rejouée indéfiniment. X-Nolvi-Signature-V2 signe `${horodatage}.${événement}.${corps}` avec le même secret :
// le récepteur peut refuser un horodatage hors tolérance (5 minutes documentées).
// L'horodatage est en millisecondes Unix, comme X-Nolvi-Timestamp. L'événement est la valeur de X-Nolvi-Event : sans
// lui dans le message signé, un récepteur qui route sur cet en-tête ferait confiance à une valeur modifiable (MD-02).
//
// L'ancien en-tête X-Nolvi-Signature garde exactement sa valeur historique pour les intégrations
// existantes, jusqu'à la v2.0.

export interface WebhookSignatures {
  /** sha256=HMAC(secret, corps) : valeur historique, inchangée. */
  legacy: string;
  /** sha256=HMAC(secret, "<horodatage>.<événement>.<corps>") : lie l'horodatage et l'événement au corps. */
  v2: string;
}

function hmacHex(secret: string, message: string): string {
  return createHmac("sha256", secret).update(message).digest("hex");
}

export function signWebhookPayload(
  secret: string,
  timestamp: string,
  event: string,
  body: string,
): WebhookSignatures {
  return {
    legacy: `sha256=${hmacHex(secret, body)}`,
    v2: `sha256=${hmacHex(secret, `${timestamp}.${event}.${body}`)}`,
  };
}
