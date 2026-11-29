import Decimal from "decimal.js";
import {
  isVatOnDebitsApplicable,
  type DeliveryAddress,
  type InvoiceDto,
  type DepositSnapshot,
  type OperationCategory,
  type PriorInvoiceRef,
  type VatTotals,
} from "@kessel/shared";
import type { ClientIdentity, OrgIdentity } from "./invoice-issue.service";
import { readBuyerLegal, readSellerLegal } from "./legal-snapshot";

// toFacturxPayload — mappe une InvoiceDto ÉMISE vers le JSON attendu par `services/facturx`
// (services/facturx/app/models.py::InvoicePayload).
//
// SOURCE DE VÉRITÉ : les snapshots FIGÉS à l'émission (sellerSnapshot, buyerSnapshot, vatSnapshot) et les
// totaux persistés sont recopiés VERBATIM (FX-02, T-3-20) — aucun total ni aucune TVA n'est recalculé ici.
// La SEULE valeur dérivée est `Line.lineTotal` (BT-131), que Python ne peut pas calculer sans multiplier :
// voir allocateLineTotals. Identifiants de la réforme (SIRET, SIREN 9 chiffres BT-30/BT-47, routage BT-34/BT-49)
// lus par legal-snapshot (dérivation unique, snapshots v1.2 tolérés) ; `vatOnDebitsApplies` est le booléen D-09
// évalué ici, Python l'affiche sans le recalculer. Fonction pure, sans I/O. Lève une Error si l'entrée n'est pas une facture
// émise complète — l'appelant (best-effort) la traduit en facturxStatus=FAILED.

const MONEY_SCALE = 2;
const PERCENT = 100;
const INVOICE_TIME_ZONE = "Europe/Paris";
const CENTS_PER_EURO = 100;

// Rôle documentaire d'une facture (phase 3) : il décide du type BT-3, du suffixe BT-23 et des blocs du PDF.
export type InvoiceBillingRole = "STANDARD" | "DEPOSIT_PAID" | "FINAL_AFTER_DEPOSIT" | "DEPOSIT_CREDIT_NOTE";

// Faits d'encaissement d'un acompte, partagés par le payload Factur-X et le PDF Puppeteer.
export interface DepositFacts {
  collectedAt: string; // YYYY-MM-DD, jour calendaire Europe/Paris
  collectedAmount: string; // euros, 2 décimales
  gapAmount: string; // valeur absolue de l'écart d'arrondi, 2 décimales
}

export interface FacturxLine {
  description: string;
  quantity: string;
  unitPrice: string;
  vatRate: number; // pourcentage (20 = 20 %), même unité que vatSnapshot.tva[].rate
  lineTotal: string;
}

// Langue du texte visible du PDF (D-23) ; le XML, lui, ne varie jamais avec elle.
export type DocumentLocale = "fr" | "en";

export interface FacturxPayload {
  locale: DocumentLocale;
  invoiceNumber: string;
  issuedAt: string; // YYYY-MM-DD, jour calendaire Europe/Paris
  docType: InvoiceDto["docType"];
  currency: string;
  dueDate: string | null;
  seller: {
    name: string;
    vatNumber: string | null;
    siren: string | null;
    siret: string | null;
    routingAddress: string | null;
    country: string;
    legalStreet: string | null;
    legalPostalCode: string | null;
    legalCity: string | null;
    legalCountry: string;
  };
  buyer: {
    name: string;
    siren: string | null;
    siret: string | null;
    routingAddress: string | null;
    country: string;
    street: string | null;
    postalCode: string | null;
    city: string | null;
  } | null;
  operationCategory: OperationCategory | null;
  deliveryAddress: DeliveryAddress | null;
  vatOnDebitsApplies: boolean;
  billingRole: InvoiceBillingRole;
  priorInvoices: PriorInvoiceRef[]; // BG-3, recopié des références figées à l'émission
  paidAmount: string | null; // BT-113, acompte payé seulement (= ttcTotal)
  duePayableAmount: string | null; // BT-115 : "0.00" sur un acompte payé, sinon null (Python reprend le TTC)
  deposit: DepositFacts | null; // faits du PDF d'acompte
  // Références Chorus Pro (D-15). Hypothèse A3 : code service du client public -> BT-10 (BuyerReference),
  // numéro d'engagement -> BT-13 (BuyerOrderReferencedDocument). À inverser ici et dans cii.py si le comptable
  // ou Chorus Pro tranche autrement.
  buyerReference: string | null;
  orderReference: string | null;
  lines: FacturxLine[];
  vatSnapshot: VatTotals;
  htTotal: string;
  vatTotal: string;
  ttcTotal: string;
}

// Les totaux persistés (colonne Decimal) reviennent de Prisma via Decimal.toString() : "100", pas "100.00".
// Python exige exactement 2 décimales (regex Money, et htTotal == vatSnapshot.ht au caractère près).
// Mise en forme seulement : ces montants sont déjà arrondis à 2 décimales à l'émission, rien n'est recalculé.
function money(value: string): string {
  return new Decimal(value).toFixed(MONEY_SCALE);
}

// Chaîne vide -> null : Python refuse les textes vides (XmlText min_length=1).
function textOrNull(value: string | null | undefined): string | null {
  return value != null && value.trim() !== "" ? value : null;
}

// Référence saisie par l'utilisateur : espaces retirés, vide -> null (Python refuse les textes vides).
function trimmedOrNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

// Jour calendaire Europe/Paris (date légale française d'une facture), pas le jour UTC.
function parisDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: INVOICE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

// Langue figée à l'émission dans `sellerSnapshot.locale` (06-40) ; absente des snapshots antérieurs, donc fr.
// Normalisée (`en`, `en-GB`, `EN` -> en) : toute autre valeur donne fr, jamais une erreur.
export function readDocumentLocale(snapshot: unknown): DocumentLocale {
  const raw = typeof snapshot === "object" && snapshot !== null ? (snapshot as Record<string, unknown>).locale : null;
  return typeof raw === "string" && raw.trim().toLowerCase().split("-")[0] === "en" ? "en" : "fr";
}

interface LineForTotal {
  unitPrice: string;
  quantity: string;
  vatRate: string;
}

// lineTotal (BT-131) tel que sum(lineTotal) == vatSnapshot.ht (BR-CO-10) ET, en régime NORMAL,
// sum(lineTotal d'un taux) == tva[].base (BR-S-08).
//
// computeVatTotals additionne les produits quantité x prix SANS arrondi intermédiaire puis arrondit UNE
// fois (ROUND_HALF_UP) chaque base de taux ; en NORMAL l'HT est défini comme Σ de ces bases arrondies
// (D-GAP-01). On applique le même arrondi en cumulé : la ligne i reçoit round(cumul exact jusqu'à i) -
// round(cumul exact jusqu'à i-1), par groupe de taux en NORMAL (un seul groupe sinon). Chaque ligne reste
// à moins d'un centime de son produit exact, Σ groupe == base et donc Σ toutes lignes == HT — jamais
// une dérive d'un centime.
export function allocateLineTotals(
  lines: readonly LineForTotal[],
  regime: VatTotals["regime"],
): string[] {
  const groups = new Map<string, { exact: Decimal; rounded: Decimal }>();
  return lines.map((l) => {
    const key = regime === "NORMAL" ? String(Number(l.vatRate)) : "all";
    const group = groups.get(key) ?? { exact: new Decimal(0), rounded: new Decimal(0) };
    const exact = group.exact.plus(new Decimal(l.unitPrice).mul(new Decimal(l.quantity)));
    const rounded = exact.toDecimalPlaces(MONEY_SCALE, Decimal.ROUND_HALF_UP);
    groups.set(key, { exact, rounded });
    return rounded.minus(group.rounded).toFixed(MONEY_SCALE);
  });
}

// Rôle d'une facture, déduit des seuls champs figés à l'émission — point unique partagé par le payload Factur-X
// et le PDF Puppeteer. Ordre : l'avoir d'un acompte (depositSnapshot) d'abord, puis l'acompte lui-même, puis toute
// facture ou avoir de solde portant une ligne DEPOSIT. Des lignes BUDGET négatives seules ne changent rien (D-18).
export function invoiceBillingRole(
  dto: Pick<InvoiceDto, "docType" | "depositPaymentId" | "depositSnapshot" | "lines">,
): InvoiceBillingRole {
  if (dto.docType === "CREDIT_NOTE" && dto.depositSnapshot != null) return "DEPOSIT_CREDIT_NOTE";
  if (dto.docType === "INVOICE" && dto.depositPaymentId != null) return "DEPOSIT_PAID";
  if (dto.lines.some((l) => l.sourceType === "DEPOSIT")) return "FINAL_AFTER_DEPOSIT";
  return "STANDARD";
}

// Centimes entiers -> euros à 2 décimales, sans passer par un flottant.
function centsToEuros(cents: number): string {
  return new Decimal(cents).div(CENTS_PER_EURO).toFixed(MONEY_SCALE);
}

export function depositFacts(snapshot: DepositSnapshot): DepositFacts {
  return {
    collectedAt: parisDate(snapshot.collectedAt),
    collectedAmount: centsToEuros(snapshot.collectedCents),
    gapAmount: centsToEuros(Math.abs(snapshot.gapCents)),
  };
}

export function toFacturxPayload(dto: InvoiceDto): FacturxPayload {
  if (
    dto.invoiceNumber == null ||
    dto.issuedAt == null ||
    dto.vatSnapshot == null ||
    dto.sellerSnapshot == null ||
    dto.htTotal == null ||
    dto.vatTotal == null ||
    dto.ttcTotal == null
  ) {
    throw new Error("Facture non émise : snapshots et totaux figés requis pour Factur-X");
  }

  const seller = dto.sellerSnapshot as OrgIdentity;
  const buyer = dto.buyerSnapshot as ClientIdentity | null;
  const sellerLegal = readSellerLegal(dto.sellerSnapshot);
  const buyerLegal = readBuyerLegal(dto.buyerSnapshot);
  const lines = [...dto.lines].sort((a, b) => a.position - b.position);

  const lineTotals = allocateLineTotals(lines, dto.vatSnapshot.regime);
  const lineSum = lineTotals
    .reduce((acc, t) => acc.plus(new Decimal(t)), new Decimal(0))
    .toFixed(MONEY_SCALE);
  if (lineSum !== dto.vatSnapshot.ht) {
    // Depuis D-GAP-01 (HT = Σ bases par taux) cette garde ne se déclenche plus que sur un snapshot émis
    // AVANT le correctif CR-01 : jamais recalculé (D-GAP-03), il reste FAILED plutôt que d'émettre un
    // Factur-X que le schematron rejetterait (BR-CO-10). La facture légale reste intacte.
    throw new Error(`BR-CO-10 : somme des lignes ${lineSum} != HT figé ${dto.vatSnapshot.ht}`);
  }

  const billingRole = invoiceBillingRole(dto);
  const depositSnapshot = dto.depositSnapshot;
  if (billingRole === "DEPOSIT_PAID" && depositSnapshot == null) {
    throw new Error("Facture d'acompte sans encaissement figé : date d'encaissement requise pour Factur-X");
  }
  const paidDeposit = billingRole === "DEPOSIT_PAID" && depositSnapshot != null ? depositSnapshot : null;

  return {
    locale: readDocumentLocale(dto.sellerSnapshot),
    invoiceNumber: dto.invoiceNumber,
    issuedAt: parisDate(dto.issuedAt),
    docType: dto.docType,
    currency: dto.currency,
    dueDate: paidDeposit
      ? parisDate(paidDeposit.collectedAt)
      : dto.dueDate != null
        ? parisDate(dto.dueDate)
        : null,
    seller: {
      name: seller.name,
      vatNumber: textOrNull(seller.vatNumber),
      siren: sellerLegal.siren,
      siret: sellerLegal.siret,
      routingAddress: sellerLegal.routingAddress,
      country: seller.country,
      legalStreet: textOrNull(seller.legalStreet),
      legalPostalCode: textOrNull(seller.legalPostalCode),
      legalCity: textOrNull(seller.legalCity),
      legalCountry: seller.legalCountry ?? "FR",
    },
    buyer: buyer
      ? {
          name: buyer.name,
          siren: buyerLegal.siren,
          siret: buyerLegal.siret,
          routingAddress: buyerLegal.routingAddress,
          country: buyer.country ?? "FR",
          street: textOrNull(buyer.street),
          postalCode: textOrNull(buyer.postalCode),
          city: textOrNull(buyer.city),
        }
      : null,
    operationCategory: dto.operationCategory ?? null,
    deliveryAddress: dto.deliveryAddress ?? null,
    vatOnDebitsApplies: isVatOnDebitsApplicable({
      vatOnDebits: sellerLegal.vatOnDebits,
      vatRegime: dto.vatSnapshot.regime,
      operationCategory: dto.operationCategory,
    }),
    billingRole,
    priorInvoices: dto.priorInvoiceRefs.map((ref) => ({ number: ref.number, issuedAt: ref.issuedAt })),
    paidAmount: paidDeposit ? money(dto.ttcTotal) : null,
    duePayableAmount: paidDeposit ? new Decimal(0).toFixed(MONEY_SCALE) : null,
    deposit: paidDeposit ? depositFacts(paidDeposit) : null,
    // Références Chorus Pro (D-15) : réservées à un acheteur public, jamais une valeur périmée sur un client privé.
    buyerReference: buyerLegal.isPublicEntity ? trimmedOrNull(buyer?.serviceCode) : null, // BT-10 (hypothèse A3), code figé à l'émission
    orderReference: buyerLegal.isPublicEntity ? trimmedOrNull(dto.commitmentNumber) : null, // BT-13 (hypothèse A3)
    lines: lines.map((l, i) => ({
      description: l.description,
      quantity: new Decimal(l.quantity).toFixed(),
      unitPrice: new Decimal(l.unitPrice).toFixed(),
      vatRate: new Decimal(l.vatRate).mul(PERCENT).toNumber(),
      lineTotal: lineTotals[i],
    })),
    vatSnapshot: dto.vatSnapshot,
    htTotal: money(dto.htTotal),
    vatTotal: money(dto.vatTotal),
    ttcTotal: money(dto.ttcTotal),
  };
}
