// invoice-template.ts — document HTML AUTONOME (CSS inline, AUCUN fetch externe) du PDF de facture
// (INV-07). Reproduit un layout facture légal FR : en-tête vendeur (name/vatNumber/country) +
// acheteur (name/siren), numéro FA-YYYY-NNNN, date d'émission + échéance (fr-FR), tableau des lignes
// (description, quantité, prix unitaire, taux TVA), puis le bloc HT/TVA/TTC + mention légale.
//
// SÉCURITÉ (T-02-23 / T-3-pdf-xss) : TOUT champ utilisateur (description, name, siren, siret, vatNumber, adresse de livraison, nature) est
// échappé via escapeHtml AVANT injection. AUCUNE ressource réseau (pas de <link>/<img src=http>/@import) :
// le HTML est autonome, rendu par page.setContent(...{waitUntil:"load"}) — jamais de navigation URL (SSRF).
//
// RÉUTILISATION (Plan 02-05) : escapeHtml + renderVatBlock viennent VERBATIM de @kessel/proposals —
// le bloc HT/TVA/TTC + mention légale est identique au PDF de proposition (source unique, zéro dérive).
//
// LOCALE (Pitfall 6) : montants EUR + dates hardcodés "fr-FR" (rendu serveur, aucun contexte locale user).
// MONNAIE (Pitfall 2) : lineTotal = quantity × unitPrice calculé via decimal.js (jamais Number sur un
// montant). Number() est réservé au FORMATAGE d'affichage (Intl.NumberFormat / taux TVA en %).

import Decimal from "decimal.js";
import { escapeHtml, renderVatBlock } from "@kessel/proposals";
import {
  DEPOSIT_GAP_NOTE_SUFFIX,
  DEPOSIT_INVOICE_TITLE,
  DEPOSIT_NET_DUE_LABEL,
  DEPOSIT_PAID_ON_LABEL,
  DEPOSIT_REFERENCES_LABEL,
  OPERATION_CATEGORY_PDF_LABEL,
  VAT_ON_DEBITS_MENTION,
  type DeliveryAddress,
  type InvoiceDto,
  type OperationCategory,
  type PriorInvoiceRef,
  type VatTotals,
} from "@kessel/shared";
import type { DepositFacts, InvoiceBillingRole } from "./facturx-payload";

// Formateurs fr-FR — locale serveur hardcodée (Pitfall 6 : pas de contexte locale utilisateur).
const EUR_FR = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const DATE_FR = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric" });

function formatEurFr(amount: string): string {
  const n = Number(amount);
  return Number.isFinite(n) ? EUR_FR.format(n) : escapeHtml(amount);
}

// Jour calendaire déjà résolu (YYYY-MM-DD, Europe/Paris) : formaté en UTC pour ne dépendre d'aucun fuseau serveur.
const DAY_FR = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

function formatDayFr(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? escapeHtml(day) : DAY_FR.format(d);
}

// Reste à payer d'une facture d'acompte déjà encaissée.
const PAID_DEPOSIT_NET_DUE = "0.00";

function formatDateFr(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? escapeHtml(iso) : DATE_FR.format(d);
}

// Taux TVA (ex "0.2000") -> "20 %" pour l'affichage. Number() = formatage seulement (un taux, pas un montant).
function formatVatRate(rate: string): string {
  const n = Number(rate);
  return Number.isFinite(n) ? `${new Decimal(n).mul(100).toDecimalPlaces(2).toString()} %` : escapeHtml(rate);
}

// Groupes lisibles d'un SIREN (3-3-3) ou d'un SIRET (3-3-3-5) ; autre longueur inchangée.
export function formatLegalId(digits: string): string {
  if (/^\d{9}$/.test(digits)) return digits.replace(/(\d{3})(\d{3})(\d{3})/, "$1 $2 $3");
  if (/^\d{14}$/.test(digits)) return digits.replace(/(\d{3})(\d{3})(\d{3})(\d{5})/, "$1 $2 $3 $4");
  return digits;
}

// Identité vendeur figée (sellerSnapshot). country obligatoire ; vatNumber optionnel (franchise).
export interface InvoiceSellerView {
  name: string;
  vatNumber: string | null;
  country: string;
  siren: string | null;
  siret: string | null;
  // Adresse postale légale figée (mention obligatoire) ; null pour les snapshots antérieurs à la phase.
  street: string | null;
  postalCode: string | null;
  city: string | null;
}

// Identité acheteur figée (buyerSnapshot). Absente si la facture n'a pas de client.
export interface InvoiceBuyerView {
  name: string;
  siren: string | null;
  siret: string | null;
  country: string | null;
  street: string | null;
  postalCode: string | null;
  city: string | null;
}

// Ligne de facture (montants string au boundary Decimal). vatRate = string Decimal(5,4).
export interface InvoiceTemplateLine {
  description: string;
  quantity: string;
  unitPrice: string;
  vatRate: string;
}

// Entrées de rendu du PDF de facture — dérivées d'un InvoiceDto ÉMIS (snapshots figés source de vérité).
export interface InvoicePdfInput {
  docType: InvoiceDto["docType"];
  invoiceNumber: string | null;
  issuedAt: string | null;
  dueDate: string | null;
  seller: InvoiceSellerView | null;
  buyer: InvoiceBuyerView | null;
  lines: InvoiceTemplateLine[];
  vatTotals: VatTotals | undefined; // bloc HT/TVA/TTC figé à l'émission (INV-06)
  operationCategory: OperationCategory | null;
  deliveryAddress: DeliveryAddress | null;
  // Règle D-09 évaluée une seule fois (toInvoicePdfInput) : le template n'affiche qu'un booléen.
  vatOnDebitsApplies: boolean;
  // Phase 3 : rôle déduit une seule fois (invoiceBillingRole), références et faits d'encaissement figés.
  billingRole: InvoiceBillingRole;
  priorInvoices: PriorInvoiceRef[];
  deposit: DepositFacts | null;
}

function sellerIdLine(seller: InvoiceSellerView): string {
  if (!seller.siren) return "";
  const siren = `SIREN ${formatLegalId(seller.siren)}`;
  return seller.siret ? `${siren} · SIRET ${formatLegalId(seller.siret)}` : siren;
}

// "CP ville" sans espace parasite quand l'un des deux manque.
function postalCityLine(postalCode: string | null, city: string | null): string {
  return [postalCode, city].filter((p): p is string => p != null && p !== "").join(" ");
}

function renderPartyBlock(label: string, name: string, details: string[]): string {
  const detailRows = details
    .filter((d) => d.trim().length > 0)
    .map((d) => `<div class="party-detail">${escapeHtml(d)}</div>`)
    .join("");
  return `
    <div class="party">
      <div class="party-label">${escapeHtml(label)}</div>
      <div class="party-name">${escapeHtml(name)}</div>
      ${detailRows}
    </div>`;
}

function renderLinesTable(lines: InvoiceTemplateLine[]): string {
  const rows = lines
    .map((l) => {
      const lineTotal = new Decimal(l.unitPrice).mul(new Decimal(l.quantity)).toDecimalPlaces(2).toString();
      return `
        <tr>
          <td class="desc">${escapeHtml(l.description)}</td>
          <td class="num">${escapeHtml(l.quantity)}</td>
          <td class="num">${escapeHtml(formatEurFr(l.unitPrice))}</td>
          <td class="num">${escapeHtml(formatVatRate(l.vatRate))}</td>
          <td class="num">${escapeHtml(formatEurFr(lineTotal))}</td>
        </tr>`;
    })
    .join("");
  return `
    <table>
      <thead>
        <tr>
          <th class="desc">Description</th>
          <th class="num">Qté</th>
          <th class="num">Prix unit.</th>
          <th class="num">TVA</th>
          <th class="num">Total HT</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

// Lignes de références d'un solde : acomptes numérotés seulement (le BG-3 d'un avoir désigne la facture annulée).
function renderDepositReferences(input: InvoicePdfInput): string {
  if (input.billingRole !== "FINAL_AFTER_DEPOSIT" || input.docType !== "INVOICE" || input.priorInvoices.length === 0) {
    return "";
  }
  const refs = input.priorInvoices
    .map((ref) => `${escapeHtml(ref.number)} du ${formatDayFr(ref.issuedAt)}`)
    .join(", ");
  return `<div class="deposit-refs">${escapeHtml(DEPOSIT_REFERENCES_LABEL)} : ${refs}</div>`;
}

// Net à payer et note d'écart d'arrondi (D-23), sous le bloc TVA, d'une facture d'acompte payée.
function renderDepositSettlement(deposit: DepositFacts): string {
  const gapNote =
    deposit.gapAmount !== PAID_DEPOSIT_NET_DUE
      ? `<p class="legal-mention">Écart de ${escapeHtml(formatEurFr(deposit.gapAmount))} entre le TTC de la facture et le montant encaissé (${escapeHtml(formatEurFr(deposit.collectedAmount))}) : ${escapeHtml(DEPOSIT_GAP_NOTE_SUFFIX)}</p>`
      : "";
  return `
    <div class="net-due">
      <span>${escapeHtml(DEPOSIT_NET_DUE_LABEL)}</span>
      <span>${escapeHtml(formatEurFr(PAID_DEPOSIT_NET_DUE))}</span>
    </div>
    ${gapNote}`;
}

// Construit le document HTML complet imprimé par Puppeteer (A4, printBackground). CSS 100% inline,
// aucune ressource externe. Réutilise renderVatBlock (@kessel/proposals) pour HT/TVA/TTC + mention légale.
export function renderInvoiceHtml(input: InvoicePdfInput): string {
  const { invoiceNumber, issuedAt, dueDate, seller, buyer, lines, vatTotals } = input;

  const sellerBlock = seller
    ? renderPartyBlock("Émetteur", seller.name, [
        seller.street ?? "",
        postalCityLine(seller.postalCode, seller.city),
        sellerIdLine(seller),
        seller.vatNumber ? `TVA : ${seller.vatNumber}` : "",
        `Pays : ${seller.country}`,
      ])
    : "";
  const buyerBlock = buyer
    ? renderPartyBlock("Client", buyer.name, [
        buyer.street ?? "",
        postalCityLine(buyer.postalCode, buyer.city),
        buyer.country ?? "",
        buyer.siren ? `SIREN ${formatLegalId(buyer.siren)}` : "",
        buyer.siret ? `SIRET ${formatLegalId(buyer.siret)}` : "",
      ])
    : "";
  const deliveryBlock = input.deliveryAddress
    ? renderPartyBlock("Adresse de livraison", input.deliveryAddress.street, [
        `${input.deliveryAddress.postalCode} ${input.deliveryAddress.city}`,
        input.deliveryAddress.country,
      ])
    : "";
  const categoryRow = input.operationCategory
    ? `<div>Nature de l'opération : ${escapeHtml(OPERATION_CATEGORY_PDF_LABEL[input.operationCategory])}</div>`
    : "";
  const debitsMention = input.vatOnDebitsApplies
    ? `<p class="legal-mention">${escapeHtml(VAT_ON_DEBITS_MENTION)}</p>`
    : "";

  const paidDeposit = input.billingRole === "DEPOSIT_PAID" ? input.deposit : null;
  const docTitle = input.docType === "CREDIT_NOTE" ? "Avoir" : paidDeposit ? DEPOSIT_INVOICE_TITLE : "Facture";
  const dueRow = paidDeposit
    ? `<div>${escapeHtml(DEPOSIT_PAID_ON_LABEL)} ${formatDayFr(paidDeposit.collectedAt)}</div>`
    : `<div>Échéance : ${formatDateFr(dueDate)}</div>`;
  const numberLabel = invoiceNumber ? escapeHtml(invoiceNumber) : "Brouillon";

  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    color: #0f172a;
    font-size: 12px;
    line-height: 1.6;
  }
  .page { padding: 32px 40px; }
  .doc-head { display: flex; justify-content: space-between; align-items: flex-start; }
  .doc-title { font-size: 22px; font-weight: 700; letter-spacing: -0.01em; margin: 0; }
  .doc-meta { text-align: right; font-size: 11px; color: #475569; }
  .doc-meta .num { font-size: 14px; font-weight: 600; color: #0f172a; }
  .hairline { border: 0; border-top: 1px solid #e2e8f0; margin: 14px 0 20px; }
  .parties { display: flex; justify-content: space-between; gap: 32px; margin-bottom: 24px; }
  .party { flex: 1; }
  .party-label { text-transform: uppercase; letter-spacing: 0.08em; font-size: 10px; color: #64748b; margin-bottom: 4px; }
  .party-name { font-weight: 600; font-size: 13px; }
  .party-detail { color: #475569; font-size: 11px; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  thead th { text-align: left; font-size: 10px; font-weight: 500; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em; border-bottom: 1px solid #e2e8f0; padding: 6px 8px; }
  tbody td { padding: 8px; border-bottom: 1px solid #f1f5f9; vertical-align: top; }
  td.num, th.num { text-align: right; white-space: nowrap; }
  td.desc, th.desc { text-align: left; }
  tfoot .total-label { text-align: right; font-weight: 600; padding: 12px 8px 0; }
  tfoot .total-value { font-weight: 700; color: #0f172a; padding: 12px 8px 0; font-size: 13px; }
  .vat-block { margin-top: 16px; }
  .vat-block tfoot .total-ttc { color: #0f172a; font-size: 14px; border-top: 1px solid #e2e8f0; padding-top: 8px; }
  .party, .vat-block, .legal-mention { break-inside: avoid; }
  .deposit-refs { margin-top: 8px; font-size: 11px; color: #475569; }
  .net-due { display: flex; justify-content: flex-end; gap: 16px; margin-top: 8px; font-weight: 700; break-inside: avoid; }
  .legal-mention { margin-top: 10px; font-size: 10px; color: #64748b; font-style: italic; }
</style>
</head>
<body>
  <div class="page">
    <div class="doc-head">
      <h1 class="doc-title">${escapeHtml(docTitle)}</h1>
      <div class="doc-meta">
        <div class="num">${numberLabel}</div>
        <div>Émise le ${formatDateFr(issuedAt)}</div>
        ${dueRow}
        ${categoryRow}
      </div>
    </div>
    ${renderDepositReferences(input)}
    <hr class="hairline" />
    <div class="parties">
      ${sellerBlock}
      ${buyerBlock}
      ${deliveryBlock}
    </div>
    ${renderLinesTable(lines)}
    ${renderVatBlock(vatTotals)}
    ${paidDeposit ? renderDepositSettlement(paidDeposit) : ""}
    ${debitsMention}
  </div>
</body>
</html>`;
}
