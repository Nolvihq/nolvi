// Contrat partagé de la transmission à la plateforme agréée (v1.3 Phase 6, EINV-01..03 / EINV-05) :
// DTO lus par l'API et le web. TypeScript pur, sans dépendance Node.
// Aucun DTO de sortie ne porte d'identifiant, de secret ni de chiffré (D-05, T-06-505).

import type { MissingLegalField } from "./legal-identity";

// Fournisseur de PA géré par Kessel (miroir de l'enum Prisma EInvoiceProvider).
export const EINVOICE_PROVIDERS = ["SUPER_PDP"] as const;
export type EInvoiceProvider = (typeof EINVOICE_PROVIDERS)[number];

// État de la connexion vu par l'interface : aucune ligne, active, ou bloquée.
export type EInvoiceConnectionState = "none" | "connected" | "blocked";

// Environnement de la PA auquel les identifiants donnent accès.
export type EInvoiceEnvironment = "sandbox" | "production";

// Connexion PA de l'organisation, sans identifiant ni secret (D-05).
export interface EInvoiceConnectionDto {
  state: EInvoiceConnectionState;
  provider: EInvoiceProvider;
  env: EInvoiceEnvironment | null;
  companySiren: string | null;
  orgSiren: string | null;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  activatedAt: string | null;
}

// Entrée de connexion : les seuls champs qui portent un secret, jamais renvoyés.
export interface ConnectEInvoiceInput {
  clientId: string;
  clientSecret: string;
}

// Codes d'erreur de l'API e-invoicing (valeur = clé).
export const EINVOICE_ERROR_CODE = {
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  SIREN_MISMATCH: "SIREN_MISMATCH",
  UNSUPPORTED_COMPANY: "UNSUPPORTED_COMPANY",
  UNAVAILABLE: "UNAVAILABLE",
  UNKNOWN: "UNKNOWN",
  NOT_CONFIGURED: "NOT_CONFIGURED",
  ORG_SIREN_MISSING: "ORG_SIREN_MISSING",
  NOT_CONNECTED: "NOT_CONNECTED",
  RETRY_NOT_ALLOWED: "RETRY_NOT_ALLOWED",
  FILE_NOT_READY: "FILE_NOT_READY",
  TRANSMISSION_FROZEN: "TRANSMISSION_FROZEN",
} as const;
export type EInvoiceErrorCode = (typeof EINVOICE_ERROR_CODE)[keyof typeof EINVOICE_ERROR_CODE];

// Motif précis d'un RETRY_NOT_ALLOWED : CREDITED = la facture est déjà corrigée par un avoir (jamais renvoyée).
export const RETRY_NOT_ALLOWED_REASON = { CREDITED: "CREDITED" } as const;
export type RetryNotAllowedReason = (typeof RETRY_NOT_ALLOWED_REASON)[keyof typeof RETRY_NOT_ALLOWED_REASON];

// Corps d'une erreur e-invoicing ; paSiren et orgSiren servent au message d'écart de SIREN.
export interface EInvoiceErrorBody {
  code: EInvoiceErrorCode;
  message: string;
  reason?: RetryNotAllowedReason;
  paSiren?: string;
  orgSiren?: string;
}

// Statuts grossiers d'une transmission (miroir de l'enum Prisma InvoiceTransmissionStatus, ordre compris).
export const INVOICE_TRANSMISSION_STATUSES = [
  "PENDING",
  "SUBMITTING",
  "SUBMITTED",
  "DEPOSITED",
  "REJECTED",
  "REFUSED",
  "FAILED",
  "NOT_APPLICABLE",
] as const;
export type InvoiceTransmissionStatus = (typeof INVOICE_TRANSMISSION_STATUSES)[number];

// Raisons d'un échec FAILED (texte libre en base, union ici).
export type TransmissionFailureReason =
  | "PRECHECK"
  | "RETRIES_EXHAUSTED"
  | "FILE_NOT_READY"
  | "FILE_ALTERED"
  | "CONNECTION_REPLACED";

// Raisons d'un statut NOT_APPLICABLE.
export type TransmissionNotApplicableReason =
  | "PRIVATE_BUYER"
  | "FOREIGN_BUYER"
  | "PUBLIC_ENTITY"
  | "CORRECTS_REJECTED_OR_REFUSED"
  | "CORRECTS_UNACCEPTED";

// Codes de cycle de vie de la réforme (DGFiP), de "200" à "213".
export const TRANSMISSION_LIFECYCLE_CODES = [
  "200",
  "201",
  "202",
  "203",
  "204",
  "205",
  "206",
  "207",
  "208",
  "209",
  "210",
  "211",
  "212",
  "213",
] as const;
export type TransmissionLifecycleCode = (typeof TRANSMISSION_LIFECYCLE_CODES)[number];

// Résumé de transmission affiché en pastille (liste et détail de facture).
export interface InvoiceTransmissionBadgeDto {
  status: InvoiceTransmissionStatus;
  lifecycleCode: TransmissionLifecycleCode | null;
  reasonCode: TransmissionFailureReason | TransmissionNotApplicableReason | null;
  connectionBlocked: boolean;
}

// Types d'événements de l'historique (miroir de l'enum Prisma InvoiceTransmissionEventKind, ordre compris).
export const TRANSMISSION_EVENT_KINDS = [
  "QUEUED",
  "FILE_FROZEN",
  "SENT",
  "FAILED",
  "RETRIED",
  "PA_LIFECYCLE",
  "PA_REJECTED",
  "PA_OTHER",
  // Événements propres à Kessel de la notification d'encaissement (212), jamais affichés avec une ligne de détail.
  "COLLECTION_QUEUED",
  "COLLECTION_SENT",
  "COLLECTION_RETRYING",
  "COLLECTION_FAILED",
] as const;
export type TransmissionEventKind = (typeof TRANSMISSION_EVENT_KINDS)[number];

// Événement de l'historique d'une transmission, jamais le code brut de la PA.
export interface InvoiceTransmissionEventDto {
  id: string;
  kind: TransmissionEventKind;
  lifecycleCode: TransmissionLifecycleCode | null;
  reason: string | null;
  occurredAt: string;
}

// État de la notification d'encaissement (212), dérivé côté serveur de la notice et des événements stockés (D-05).
export type CollectionNoticeState = "WAITING_DEPOSIT" | "QUEUED" | "SENT" | "RETRYING" | "FAILED" | "CONFIRMED";

// Bloc d'encaissement du détail : jamais recalculé par le web. nextAttemptAt n'est renseigné qu'en RETRYING ;
// canResend n'est vrai qu'en FAILED, pour un échec que l'owner peut relancer.
export interface InvoiceCollectionDto {
  state: CollectionNoticeState;
  nextAttemptAt: string | null;
  canResend: boolean;
}

// Détail d'une transmission : pastille, empreinte du fichier figé, motif de la PA et historique.
export interface InvoiceTransmissionDetailDto extends InvoiceTransmissionBadgeDto {
  id: string;
  invoiceId: string;
  frozenSha256: string | null;
  paReason: string | null;
  lastEventAt: string | null;
  canRetry: boolean;
  // null : pas de notice, notice sans objet (NOT_DUE), avoir, ou transmission rejetée, refusée ou sans objet.
  collection: InvoiceCollectionDto | null;
  events: InvoiceTransmissionEventDto[];
}

// Réponse de GET api/einvoicing/invoices/:invoiceId/transmission : null tant que la facture n'a pas de transmission.
export interface InvoiceTransmissionLookupDto {
  transmission: InvoiceTransmissionDetailDto | null;
}

// Échéance de la réforme : premier jour où l'émission de factures électroniques devient obligatoire (EINV-07, D-10).
// Constante unique : le compte à rebours du web la lit, l'API ne l'utilise pas pour le verdict.
export const EINVOICING_DEADLINE = "2027-09-01";

// État d'un bloc de l'état de préparation : fait ou à faire.
export type ReadinessState = "done" | "todo";

// État de préparation « prêt pour le 1er septembre 2027 », calculé à chaque lecture par l'API (EINV-07, D-11).
// Les cinq groupes de factures sont disjoints ; NOT_APPLICABLE n'est pas compté. `latestErrors` ne porte ni motif
// de la PA ni code brut : seulement le numéro de facture, la pastille et la date (T-07-20).
export interface EInvoicingReadinessDto {
  overall: "ready" | "todo";
  legal: { state: ReadinessState; missing: MissingLegalField[] };
  connection: {
    state: EInvoiceConnectionState;
    provider: EInvoiceProvider | null;
    env: EInvoiceEnvironment | null;
    lastTestAt: string | null;
    lastTestOk: boolean | null;
    ready: boolean;
  };
  invoices: {
    total: number;
    counts: { waiting: number; tracked: number; collected: number; rejected: number; failed: number };
    latestErrors: { invoiceId: string; invoiceNumber: string | null; badge: InvoiceTransmissionBadgeDto; at: string }[];
  };
  clients: { frenchWithoutSiren: number; publicEntities: number };
}
