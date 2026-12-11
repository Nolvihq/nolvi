// @nolvi/shared/contracts/invoicing — Contrats partagés du moteur de facturation (Phase 2 v1.2, INV-*).
//
// SOURCE DE VÉRITÉ UNIQUE front/back : enums const-object (miroirs des enums Prisma, anti-drift,
// pattern DealStatus/TimeEntryStatus), et shapes Input/Dto consommés par les controllers NestJS
// (dérivés en DTO class-validator) ET le front web. TypeScript PUR — AUCUN import de framework.
//
// Règle Decimal-boundary : tout montant monétaire (quantity, unitPrice, ht/vat/ttc) transite en
// STRING au boundary (jamais Number — dérive float, Pitfall répété v1.1). vatRate est un nombre
// (ex. 0.20) côté Input pour l'appel computeVatTotals, string côté Dto (reflet de la colonne Decimal).

import type { VatTotals } from "../vat";
import type { MissingLegalField } from "./legal-identity";
import type { InvoiceTransmissionBadgeDto } from "./einvoicing";
import type { RefundStatus } from "./refund";

// === Enums const-object (miroirs des enums Prisma) ===

// Cycle de vie UNI-DIRECTIONNEL : DRAFT -> ISSUED -> PAID (ISSUED immuable, INV-05).
export const InvoiceStatus = {
  DRAFT: "DRAFT",
  ISSUED: "ISSUED",
  PAID: "PAID",
} as const;
export type InvoiceStatus = (typeof InvoiceStatus)[keyof typeof InvoiceStatus];
export const INVOICE_STATUS_VALUES = Object.values(InvoiceStatus) as InvoiceStatus[];

// v1.3 P2 (LEGAL-03) : nature de l'opération, miroir de l'enum Prisma OperationCategory.
export const OperationCategory = {
  GOODS: "GOODS",
  SERVICES: "SERVICES",
  MIXED: "MIXED",
} as const;
export type OperationCategory = (typeof OperationCategory)[keyof typeof OperationCategory];

/** Libellés UI de la catégorie d'opération. */
export const OPERATION_CATEGORY_LABEL: Record<OperationCategory, string> = {
  SERVICES: "Prestation de services",
  GOODS: "Livraison de biens",
  MIXED: "Biens et services",
};

/** Libellés PDF de la catégorie d'opération (mention de nature de l'opération). */
export const OPERATION_CATEGORY_PDF_LABEL: Record<OperationCategory, string> = {
  SERVICES: "Prestation de services",
  GOODS: "Livraison de biens",
  MIXED: "Livraison de biens et prestation de services",
};

/** Mention légale de l'option TVA sur les débits (D-09). */
export const VAT_ON_DEBITS_MENTION = "Option pour le paiement de la taxe d'après les débits.";

// Mentions de paiement du Code de commerce (L441-9, L441-10, D441-5) : texte fixe, non configurable (D-17).
// Mêmes mots que les notes PMD, PMT et AAB du CII (services/facturx/app/cii.py).
export const LATE_PENALTIES_MENTION = "En cas de retard de paiement, pénalités au taux de trois fois le taux d'intérêt légal.";
export const RECOVERY_INDEMNITY_MENTION = "Indemnité forfaitaire pour frais de recouvrement en cas de retard de paiement : 40 €.";
export const NO_DISCOUNT_MENTION = "Pas d'escompte pour paiement anticipé.";

// Équivalents anglais des libellés PDF (D-23) : traductions de courtoisie, à faire relire par un comptable
// avant la première facture anglaise envoyée à un vrai client (UI-SPEC A-10). Pas de tiret cadratin ni demi-cadratin.
export const OPERATION_CATEGORY_PDF_LABEL_EN: Record<OperationCategory, string> = {
  SERVICES: "Provision of services",
  GOODS: "Supply of goods",
  MIXED: "Supply of goods and provision of services",
};
export const VAT_ON_DEBITS_MENTION_EN = "Option for payment of VAT on debits.";
export const LATE_PENALTIES_MENTION_EN = "In case of late payment, penalties at three times the legal interest rate.";
export const RECOVERY_INDEMNITY_MENTION_EN = "Flat-rate indemnity for recovery costs in case of late payment: €40.";
export const NO_DISCOUNT_MENTION_EN = "No discount for early payment.";

/** Adresse de livraison facultative d'une facture (D-12, BG-15). */
export interface DeliveryAddress {
  street: string;
  postalCode: string;
  city: string;
  country: string;
}

// D-13 : moyen d'un paiement manuel hors Stripe (NULL = Stripe ou historique).
export const InvoicePaymentMethod = {
  TRANSFER: "TRANSFER",
  CHECK: "CHECK",
  OTHER: "OTHER",
} as const;
export type InvoicePaymentMethod = (typeof InvoicePaymentMethod)[keyof typeof InvoicePaymentMethod];

/** D-13 : marquer une facture ISSUED payée hors Stripe. `paidAt` ISO 8601, défaut serveur = aujourd'hui. */
export interface MarkInvoicePaidInput {
  paidAt?: string;
  method: InvoicePaymentMethod;
}

/** D-07 : taux de TVA d'une ligne de brouillon (taux dans [0,1]). */
export interface InvoiceLineVatRateInput {
  lineId: string;
  vatRate: number;
}

// Provenance d'une ligne : budget projet, temps facturable (T&M), saisie libre, ou acompte encaissé (v1.3 P3).
export const InvoiceSource = {
  BUDGET: "BUDGET",
  TIME: "TIME",
  FREE: "FREE",
  DEPOSIT: "DEPOSIT",
} as const;
export type InvoiceSource = (typeof InvoiceSource)[keyof typeof InvoiceSource];
export const INVOICE_SOURCE_VALUES = Object.values(InvoiceSource) as InvoiceSource[];

// Série séquentielle : FA (factures), AV (avoirs) — compteurs distincts (INV-04/09).
export const InvoiceSeries = {
  FA: "FA",
  AV: "AV",
} as const;
export type InvoiceSeries = (typeof InvoiceSeries)[keyof typeof InvoiceSeries];
export const INVOICE_SERIES_VALUES = Object.values(InvoiceSeries) as InvoiceSeries[];

// Type de document : facture ou avoir (seule correction légale, INV-09).
export const InvoiceDocType = {
  INVOICE: "INVOICE",
  CREDIT_NOTE: "CREDIT_NOTE",
} as const;
export type InvoiceDocType = (typeof InvoiceDocType)[keyof typeof InvoiceDocType];
export const INVOICE_DOC_TYPE_VALUES = Object.values(InvoiceDocType) as InvoiceDocType[];

// === Factures d'acompte (v1.3 P3, DEP-*) ===

/**
 * Liste fermée des taux de TVA français que le web propose et que le serveur accepte à la correction du taux d'un
 * brouillon d'acompte (03 IN-08) : une seule source, pour qu'un sélecteur n'offre jamais un taux refusé en 400.
 */
export const FRENCH_VAT_RATE_CHOICES: readonly number[] = [0.2, 0.1, 0.055, 0.021, 0];

/** Encaissement figé sur une facture d'acompte (D-23) : `gapCents` = TTC de la facture moins l'encaissé, en centimes signés. */
export interface DepositSnapshot {
  collectedAt: string; // ISO, Payment.paidAt
  collectedCents: number; // Payment.amountCents
  gapCents: number;
  /** G-03-10 : budget illisible, TVA au taux par défaut de l'org, à vérifier avant émission ; clé absente sinon. */
  rateFallback?: true;
  /**
   * 03 IN-07 : date ISO de la dernière correction du taux par le propriétaire ; clé absente tant que le taux n'a pas
   * été corrigé. `rateFallback` reste posé, pour que le taux reste corrigeable ; cette clé distingue un taux corrigé
   * d'un taux jamais confirmé.
   */
  rateCorrectedAt?: string;
}

/** Facture d'acompte citée par une facture finale (BT-25/BT-26) ; `issuedAt` = YYYY-MM-DD Europe/Paris. */
export interface PriorInvoiceRef {
  number: string;
  issuedAt: string;
}

export type DepositEmailStatus = "PENDING" | "SENT" | "FAILED" | "NO_SMTP" | "NO_RECIPIENT";

/** Acompte repris sur une facture finale : une facture d'acompte émise, ou un paiement v1.1 sans facture. */
export interface DepositRef {
  kind: "INVOICE" | "PAYMENT";
  id: string;
}

/**
 * Nombre maximal de références d'acompte d'une facture : une seule borne pour les DTO de création et d'édition, le
 * service (normalizeDepositRefs) et l'outil MCP, afin qu'aucune liste acceptée à l'entrée ne soit refusée plus loin
 * (03 IN-03, IN-05). C'est la valeur que le service appliquait déjà : aucune sélection stockée ne devient invalide.
 */
export const MAX_DEPOSIT_REFS = 50;

/** Acompte proposé à la reprise sur une facture finale (D-09) : reste disponible, par taux. Montants en string. */
export interface AvailableDepositDto {
  ref: DepositRef;
  invoiceNumber: string | null; // null pour un acompte v1.1 sans facture (D-18)
  collectedAt: string; // ISO
  collectedAmountTtc: string; // "1200.00"
  remainingHt: string;
  byRate: { vatRate: string; remainingHt: string }[];
  partiallyDeducted: boolean;
}

export const INVOICE_ERROR_CODE = {
  BUDGET_ALREADY_BILLED: "BUDGET_ALREADY_BILLED",
  DEPOSIT_UNAVAILABLE: "DEPOSIT_UNAVAILABLE",
  DEPOSIT_DRAFT_PENDING: "DEPOSIT_DRAFT_PENDING",
  DEPOSIT_AVAILABLE_UNSELECTED: "DEPOSIT_AVAILABLE_UNSELECTED",
  DEPOSIT_DRAFT_LOCKED: "DEPOSIT_DRAFT_LOCKED",
  DEPOSIT_CITED: "DEPOSIT_CITED",
  CREDIT_NOTE_EXISTS: "CREDIT_NOTE_EXISTS",
} as const;
export type InvoiceErrorCode = (typeof INVOICE_ERROR_CODE)[keyof typeof INVOICE_ERROR_CODE];

// Libellés PDF partagés TS / render.py (contrôlés par facturx-contract.spec.ts).
export const DEPOSIT_INVOICE_TITLE = "Facture d'acompte";
export const DEPOSIT_PAID_ON_LABEL = "Acompte versé le";
export const DEPOSIT_NET_DUE_LABEL = "Net à payer";
export const DEPOSIT_REFERENCES_LABEL = "Factures d'acompte";
export const DEPOSIT_GAP_NOTE_SUFFIX = "arrondi du HT et de la TVA.";
// Références Chorus Pro (D-15) imprimées dans l'en-tête des deux PDF.
export const COMMITMENT_NUMBER_LABEL = "Numéro d'engagement :";
export const SERVICE_CODE_LABEL = "Code service :";
export const COMMITMENT_NUMBER_LABEL_EN = "Commitment number:";
export const SERVICE_CODE_LABEL_EN = "Service code:";
export const DEPOSIT_INVOICE_TITLE_EN = "Deposit invoice";
export const DEPOSIT_PAID_ON_LABEL_EN = "Deposit paid on";
export const DEPOSIT_NET_DUE_LABEL_EN = "Net payable";
export const DEPOSIT_REFERENCES_LABEL_EN = "Deposit invoices";
export const DEPOSIT_GAP_NOTE_SUFFIX_EN = "rounding of the total excl. VAT and of VAT.";

/** Langue du texte visible d'un document PDF. */
export type PdfLegalLocale = "fr" | "en";

export interface PdfLegalLabels {
  operationCategory: Record<OperationCategory, string>;
  vatOnDebitsMention: string;
  latePenaltiesMention: string;
  recoveryIndemnityMention: string;
  noDiscountMention: string;
  depositInvoiceTitle: string;
  depositPaidOnLabel: string;
  depositNetDueLabel: string;
  depositReferencesLabel: string;
  depositGapNoteSuffix: string;
  commitmentNumberLabel: string;
  serviceCodeLabel: string;
}

const PDF_LEGAL_LABELS: Record<PdfLegalLocale, PdfLegalLabels> = {
  fr: {
    operationCategory: OPERATION_CATEGORY_PDF_LABEL,
    vatOnDebitsMention: VAT_ON_DEBITS_MENTION,
    latePenaltiesMention: LATE_PENALTIES_MENTION,
    recoveryIndemnityMention: RECOVERY_INDEMNITY_MENTION,
    noDiscountMention: NO_DISCOUNT_MENTION,
    depositInvoiceTitle: DEPOSIT_INVOICE_TITLE,
    depositPaidOnLabel: DEPOSIT_PAID_ON_LABEL,
    depositNetDueLabel: DEPOSIT_NET_DUE_LABEL,
    depositReferencesLabel: DEPOSIT_REFERENCES_LABEL,
    depositGapNoteSuffix: DEPOSIT_GAP_NOTE_SUFFIX,
    commitmentNumberLabel: COMMITMENT_NUMBER_LABEL,
    serviceCodeLabel: SERVICE_CODE_LABEL,
  },
  en: {
    operationCategory: OPERATION_CATEGORY_PDF_LABEL_EN,
    vatOnDebitsMention: VAT_ON_DEBITS_MENTION_EN,
    latePenaltiesMention: LATE_PENALTIES_MENTION_EN,
    recoveryIndemnityMention: RECOVERY_INDEMNITY_MENTION_EN,
    noDiscountMention: NO_DISCOUNT_MENTION_EN,
    depositInvoiceTitle: DEPOSIT_INVOICE_TITLE_EN,
    depositPaidOnLabel: DEPOSIT_PAID_ON_LABEL_EN,
    depositNetDueLabel: DEPOSIT_NET_DUE_LABEL_EN,
    depositReferencesLabel: DEPOSIT_REFERENCES_LABEL_EN,
    depositGapNoteSuffix: DEPOSIT_GAP_NOTE_SUFFIX_EN,
    commitmentNumberLabel: COMMITMENT_NUMBER_LABEL_EN,
    serviceCodeLabel: SERVICE_CODE_LABEL_EN,
  },
};

/** Libellés légaux partagés des PDF (Factur-X et Puppeteer) pour la langue d'un document. */
export function pdfLegalLabels(locale: PdfLegalLocale): PdfLegalLabels {
  return PDF_LEGAL_LABELS[locale];
}

// === Shapes Input (boundary d'écriture) ===

// Ligne libre/temps/budget fournie à la création. Montants en string (Decimal-boundary).
export interface InvoiceLineInput {
  sourceType: InvoiceSource;
  timeEntryId?: string | null;
  description: string;
  quantity: string;
  unitPrice: string;
  vatRate: number; // ex. 0.20 pour 20% (consommé par computeVatTotals)
  position: number;
}

// Payload de création d'une facture DRAFT (INV-01/02/03). Combine budget projet, temps réclamé
// (timeEntryIds — claim POOL "bill-what-you-can"), et lignes libres.
export interface CreateInvoiceInput {
  projectId?: string | null;
  clientOrgId?: string | null;
  dueDate?: string | null;
  budgetLines?: boolean; // true => matérialise les lignes depuis Project.budgetSnapshot
  timeEntryIds?: string[];
  freeLines?: InvoiceLineInput[];
  depositRefs?: DepositRef[]; // v1.3 P3 : acomptes à reprendre sur la facture finale
}

// === Shapes Dto (boundary de lecture) — Decimal -> string, dates ISO string ===

export interface InvoiceLineDto {
  id: string;
  sourceType: InvoiceSource;
  timeEntryId: string | null;
  description: string;
  quantity: string;
  unitPrice: string;
  vatRate: string; // Decimal(5,4) -> string
  position: number;
}

export interface InvoiceDto {
  id: string;
  orgId: string;
  projectId: string | null;
  clientOrgId: string | null;
  docType: InvoiceDocType;
  series: InvoiceSeries;
  status: InvoiceStatus;
  invoiceNumber: string | null;
  issuedAt: string | null;
  dueDate: string | null;
  correctedInvoiceId: string | null;
  vatSnapshot: VatTotals | null; // figé à l'émission (INV-06)
  sellerSnapshot: unknown | null; // identité org figée (name, vatNumber, country, regime, siret, vatOnDebits, routingAddress)
  buyerSnapshot: unknown | null; // identité client figée (name, siren, isPublicEntity, routingAddress)
  operationCategory: OperationCategory | null; // null = facture émise avant la phase 2, jamais inventé
  deliveryAddress: DeliveryAddress | null;
  // Numéro d'engagement Chorus Pro (BT-13), modifiable sur un brouillon seulement, figé à l'émission (D-15).
  commitmentNumber: string | null;
  htTotal: string | null;
  vatTotal: string | null;
  ttcTotal: string | null;
  currency: string;
  facturxStatus: string | null;
  facturxError: string | null; // raison du dernier échec Factur-X, null si DONE (D-GAP-03)
  paidAt: string | null;
  lastReminderAt: string | null;
  reminderCount: number;
  depositPaymentId: string | null; // v1.3 P3 : paiement dont cette facture est la facture d'acompte
  depositSnapshot: DepositSnapshot | null;
  priorInvoiceRefs: PriorInvoiceRef[]; // [] si aucune facture d'acompte citée
  depositEmailStatus: DepositEmailStatus | null;
  depositEmailAt: string | null;
  overdue: boolean; // DÉRIVÉ (ISSUED + dueDate < now, INV-10) — jamais stocké
  lines: InvoiceLineDto[];
  createdAt: string;
  updatedAt: string;
}

// === Read-models UI facturation (Phase 6, INVUI-01..03) ===

/** Ligne de la liste des factures, enrichie client/projet/avoir. */
export interface InvoiceListItemDto {
  id: string;
  status: InvoiceStatus;
  docType: InvoiceDocType;
  series: InvoiceSeries;
  invoiceNumber: string | null;
  issuedAt: string | null;
  dueDate: string | null;
  htTotal: string | null;
  vatTotal: string | null;
  ttcTotal: string | null;
  currency: string;
  overdue: boolean;
  lastReminderAt: string | null;
  reminderCount: number;
  facturxStatus: string | null;
  facturxError: string | null;
  createdAt: string;
  clientOrgId: string | null;
  clientName: string | null;
  projectId: string | null;
  projectTitle: string | null;
  correctedInvoiceId: string | null;
  hasCreditNote: boolean;
  hasBudgetLines: boolean; // D-09 : la facture porte au moins une ligne BUDGET
  isDeposit: boolean; // v1.3 P3 : facture d'acompte (depositPaymentId non nul)
  transmission?: InvoiceTransmissionBadgeDto | null; // v1.3 P6 : résumé de transmission PA, rempli par 06-06
  // v1.4 P5 : un virement reçu attend une validation (facture émise). Rempli par le serveur sur chaque liste.
  bankTransferPending?: boolean;
}

/** D-14 : routage d'une facture à un client public ; manuel tant que la PA ne prend pas le B2G. */
export type PublicRoutingMode = "manual" | "via_pa";

/**
 * Plan de remboursement d'un futur avoir (v1.4 P2, D-01, C6) : calculé en base seulement, sans appel Stripe. Ni moyen
 * de paiement ni motif de blocage : l'état du PaymentIntent et des litiges n'est vérifié qu'à l'envoi.
 */
export interface RefundPlanDto {
  kind: "STRIPE" | "MANUAL" | "NONE";
  amountCents: number | null; // montant encaissé à rendre ; null quand rien n'a été encaissé
  amountDiffers: boolean; // D-08 : le montant encaissé diffère du total de l'avoir
}

/**
 * État bancaire d'une facture (v1.4 P5, BANK-05), calculé par le serveur, jamais dérivé par le web (même règle que les
 * drapeaux de transmission). Une date et deux booléens : aucun libellé ni nom de payeur.
 */
export interface InvoiceBankInfoDto {
  statementUpTo: string | null; // YYYY-MM-DD : fin de période la plus récente du compte le moins à jour de l'org, null sans import
  transferPending: boolean; // un crédit SUGGESTED (proposition à valider) est lié à cette facture encore émise
  statementBeforeDueDate: boolean; // relevé connu et antérieur au jour d'échéance (Paris) ; faux sans relevé ni échéance
}

/** Détail d'une facture : DTO complet + libellés résolus et avoir lié. */
export interface InvoiceDetailDto extends InvoiceDto {
  clientName: string | null;
  projectTitle: string | null;
  correctedInvoiceNumber: string | null; // numéro de la facture d'origine (avoir)
  creditNoteId: string | null; // avoir existant pour cette facture
  creditNoteNumber: string | null;
  paymentMethod: InvoicePaymentMethod | null; // D-13 ; NULL = Stripe ou historique
  isDeposit: boolean;
  // 07-06 : calculés par le serveur (un membre ne lit pas la connexion PA), jamais dérivés par le web (D-08, D-14).
  transmissionRulesApply: boolean; // les règles de transmission s'appliquent à cette facture
  dueDateRequired: boolean; // échéance exigée à l'émission (D-16), faux hors brouillon et pour un avoir
  publicRoutingMode: PublicRoutingMode | null; // null pour un client privé ou sans client
  collectedAt: string | null; // ISO, acompte seulement (depositSnapshot)
  collectedAmountTtc: string | null; // "1200.00", acompte seulement
  roundingGapCents: number | null; // D-23 : non nul seulement si l'écart est non nul
  citedBy: { id: string; invoiceNumber: string | null }[]; // factures actives qui reprennent cet acompte (D-20)
  autoEmail: { status: DepositEmailStatus; at: string | null } | null; // D-19
  // v1.4 P2 : null hors facture émise ou payée sans avoir (brouillon, avoir, facture déjà avoirée).
  refundPlan: RefundPlanDto | null;
  // Statut du remboursement de l'avoir de cette facture, null sans ligne Refund.
  creditNoteRefund: { status: RefundStatus } | null;
  // v1.4 P5 : fraîcheur du relevé bancaire et virement en attente, avant une relance.
  bank: InvoiceBankInfoDto;
}

/** Avertissement avant envoi d'une proposition (D-03) : acompte prévu et informations légales manquantes. Jamais bloquant. */
export interface ProposalDepositReadinessDto {
  depositPlanned: boolean; // proposal.depositPercent ?? org.defaultDepositPercent > 0
  clientOrgId: string | null; // Deal.clientOrgId
  missing: MissingLegalField[]; // computeLegalChecklist(org, client)
}

/** Pool de temps facturable : `truncated` = true quand le pool dépasse la borne et que des saisies sont omises (WR-11). */
export interface BillableTimeListDto {
  items: BillableTimeEntryDto[];
  truncated: boolean;
}

/** Entrée de temps facturable du pool. Jamais de coût interne (marge) exposé ici. */
export interface BillableTimeEntryDto {
  id: string;
  date: string; // YYYY-MM-DD
  durationMinutes: number;
  description: string | null;
  hourlyRate: string;
  amountHt: string; // indicatif : quantité 4 décimales x taux, 2 décimales (comme createDraft)
  userName: string | null;
  taskTitle: string | null;
}

/** Lien de paiement Stripe à la demande (D-10). clientSecret conservé (rétro-compatible). */
export interface InvoicePayLinkDto {
  clientSecret: string;
  paymentToken: string;
  url: string;
  /** Expiration du lien (ISO, D-01 : 30 jours après création). */
  expiresAt: string;
}
