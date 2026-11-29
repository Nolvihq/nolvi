// Correspondance entre le diagnostic Factur-X persisté dans Invoice.facturxError et une clé de catalogue.
//
// Le diagnostic est écrit en français par l'API (apps/api/src/invoices/invoice-finalization.service.ts et
// packages/invoicing/src/facturx-payload.ts), jamais réécrit en base. L'ensemble est fermé : seul l'affichage passe
// par cette table. Un texte inconnu retombe sur une clé générique, donc aucun français n'atteint un utilisateur
// anglais même si l'API change un message. Module pur, sans import : le projet de tests racine le charge tel quel.
//
// Les textes ci-dessous sont des clés de correspondance, jamais affichés. Le test tests/facturx-error-map.spec.ts
// vérifie qu'ils figurent toujours mot pour mot dans les deux fichiers sources.

export const FACTURX_STORED_TEXT = {
  service: "Service Factur-X indisponible ou génération refusée (détail dans les journaux de l'API)", // i18n-ignore: texte source persisté par l'API, clé de correspondance jamais affichée
  storage: "Stockage du PDF Factur-X ou mise à jour du statut impossible", // i18n-ignore: texte source persisté par l'API, clé de correspondance jamais affichée
  payloadPrefix: "Payload Factur-X refusé : ", // i18n-ignore: texte source persisté par l'API, clé de correspondance jamais affichée
  notIssued: "Facture non émise : snapshots et totaux figés requis pour Factur-X", // i18n-ignore: texte source persisté par l'API, clé de correspondance jamais affichée
  depositUnpaid: "Facture d'acompte sans encaissement figé : date d'encaissement requise pour Factur-X", // i18n-ignore: texte source persisté par l'API, clé de correspondance jamais affichée
  brCo10Head: "BR-CO-10 : somme des lignes ", // i18n-ignore: texte source persisté par l'API, clé de correspondance jamais affichée
  brCo10Separator: " != HT figé ", // i18n-ignore: texte source persisté par l'API, clé de correspondance jamais affichée
} as const;

export interface FacturxErrorMessage {
  /** Clé qualifiée du catalogue invoice-detail. */
  key: string;
  values?: Record<string, string>;
}

const MONEY_AMOUNT = /^-?\d+(\.\d+)?$/;

// BR-CO-10 : « <tête><somme><séparateur><HT> », les deux montants étant des décimaux. Autre forme : null.
function brCo10Amounts(detail: string): { lineSum: string; ht: string } | null {
  const { brCo10Head, brCo10Separator } = FACTURX_STORED_TEXT;
  if (!detail.startsWith(brCo10Head)) return null;
  const rest = detail.slice(brCo10Head.length);
  const separatorAt = rest.indexOf(brCo10Separator);
  if (separatorAt < 0) return null;
  const lineSum = rest.slice(0, separatorAt);
  const ht = rest.slice(separatorAt + brCo10Separator.length);
  return MONEY_AMOUNT.test(lineSum) && MONEY_AMOUNT.test(ht) ? { lineSum, ht } : null;
}

function payloadMessage(detail: string): FacturxErrorMessage {
  if (detail === FACTURX_STORED_TEXT.notIssued) return { key: "invoice-detail:facturx.error.payload_not_issued" };
  if (detail === FACTURX_STORED_TEXT.depositUnpaid) {
    return { key: "invoice-detail:facturx.error.payload_deposit_unpaid" };
  }
  const amounts = brCo10Amounts(detail);
  if (amounts) return { key: "invoice-detail:facturx.error.payload_br_co_10", values: amounts };
  return { key: "invoice-detail:facturx.error.payload_unknown", values: { detail } };
}

/** Clé et valeurs d'interpolation du diagnostic stocké ; null quand aucun diagnostic n'est stocké. */
export function facturxErrorMessage(stored: string | null): FacturxErrorMessage | null {
  if (stored === null) return null;
  if (stored === FACTURX_STORED_TEXT.service) return { key: "invoice-detail:facturx.error.service" };
  if (stored === FACTURX_STORED_TEXT.storage) return { key: "invoice-detail:facturx.error.storage" };
  if (stored.startsWith(FACTURX_STORED_TEXT.payloadPrefix)) {
    return payloadMessage(stored.slice(FACTURX_STORED_TEXT.payloadPrefix.length));
  }
  return { key: "invoice-detail:facturx.error.unknown", values: { raw: stored } };
}
