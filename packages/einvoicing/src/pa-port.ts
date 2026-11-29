// pa-port.ts : la FRONTIÈRE à faker (appels à la Plateforme Agréée, I/O externe non déterministe).
//
// Types NEUTRES : aucun code propre à une PA (fr:, api:, ppf:, http_ko) ne sort de son adaptateur (D-04),
// pour qu'un second adaptateur se branche sans changer le cœur. Les codes de cycle de vie sont ceux de la
// réforme (DGFiP, "200" à "213"), pas ceux d'un fournisseur.
//
// Jeton DI Symbol OBLIGATOIRE : une interface TS n'a pas de jeton runtime et esbuild/SWC n'émet pas de
// métadonnée pour une interface. On injecte via `@Inject(PA_PORT)`.

export type PaProviderKind = "SUPER_PDP";

export interface PaCredentials {
  clientId: string;
  clientSecret: string;
}

export type PaEnvironment = "sandbox" | "production";

export const LIFECYCLE_CODES = [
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

export type LifecycleCode = (typeof LIFECYCLE_CODES)[number];

export type PaConnectionErrorCode = "INVALID_CREDENTIALS" | "UNSUPPORTED_COMPANY" | "UNAVAILABLE" | "UNKNOWN";

// La comparaison au SIREN de l'organisation (SIREN_MISMATCH) est faite par l'API, pas par l'adaptateur.
export type PaConnectionTestResult =
  | { ok: true; env: PaEnvironment; companySiren: string }
  | { ok: false; code: PaConnectionErrorCode };

export type PaEventKind = "LIFECYCLE" | "PLATFORM_REJECTED" | "OTHER";

export const PA_REASON_MAX_LENGTH = 500;

// rawCode est gardé pour l'audit et n'est jamais affiché ; reason est borné par boundPaReason.
export interface PaEvent {
  paEventId: string;
  paInvoiceId: string;
  occurredAt: string;
  kind: PaEventKind;
  lifecycleCode: LifecycleCode | null;
  rawCode: string;
  reason: string | null;
}

// Régime de traitement demandé à la PA. Absent veut dire B2B, le seul régime que la PA traite aujourd'hui.
export type PaProcessingRule = "B2B" | "B2G";

export interface PaSubmitInput {
  bytes: Uint8Array;
  externalId: string;
  processingRule?: PaProcessingRule;
}

// REFUSED = refus synchrone (pré-contrôle 400) : la PA n'a pas accepté le fichier.
export type PaSubmitResult =
  | { kind: "ACCEPTED"; paInvoiceId: string; events: PaEvent[] }
  | { kind: "REFUSED"; code: string }
  | { kind: "AUTH_FAILED" }
  | { kind: "RETRYABLE"; code: string };

export type PaFetchResult<T> = { kind: "OK"; value: T } | { kind: "AUTH_FAILED" } | { kind: "RETRYABLE"; code: string };

// Le curseur est l'identifiant d'événement PA, en chaîne décimale.
export interface PaEventPage {
  events: PaEvent[];
  lastCursor: string | null;
  hasMore: boolean;
  // Événements de la page que l'adaptateur n'a pas pu lire (absent si aucun) : l'API les journalise.
  unreadableEvents?: number;
}

// Un montant encaissé pour UN taux de TVA (DGFiP G7.45 : l'encaissement est ventilé par taux).
// vatRatePercent et amount sont des décimaux en chaîne ("5.5", "253.20"), jamais des flottants.
export interface PaCollectionAmount {
  vatRatePercent: string;
  amount: string;
}

// Avis d'encaissement (statut "Encaissée", code 212) : une entrée de amounts par taux de TVA ; l'adaptateur traduit.
export interface PaCollectionInput {
  paInvoiceId: string;
  paidOn: string;
  currency: "EUR";
  amounts: PaCollectionAmount[];
}

// REFUSED = refus définitif (4xx) : ne jamais renvoyer. RETRYABLE = résultat incertain ou transitoire.
export type PaCollectionResult =
  | { kind: "ACCEPTED"; paEventId: string | null }
  | { kind: "REFUSED"; code: string }
  | { kind: "AUTH_FAILED" }
  | { kind: "RETRYABLE"; code: string };

// Capacités d'une PA ; b2g vrai quand elle sait router vers Chorus Pro (D-14).
export interface PaCapabilities {
  readonly b2g: boolean;
}

export interface PaPort {
  readonly capabilities: PaCapabilities;
  testConnection(creds: PaCredentials): Promise<PaConnectionTestResult>;
  submit(creds: PaCredentials, input: PaSubmitInput): Promise<PaSubmitResult>;
  findSubmitted(
    creds: PaCredentials,
    query: { externalId: string; notBefore: Date },
  ): Promise<PaFetchResult<{ paInvoiceId: string } | null>>;
  listEvents(
    creds: PaCredentials,
    query: { afterCursor: string | null; limit: number },
  ): Promise<PaFetchResult<PaEventPage>>;
  listInvoiceEvents(creds: PaCredentials, paInvoiceId: string): Promise<PaFetchResult<PaEvent[]>>;
  sendCollection(creds: PaCredentials, input: PaCollectionInput): Promise<PaCollectionResult>;
}

export const PA_PORT = Symbol("PA_PORT");

// Borne un motif venu de la PA (donnée tierce) avant toute persistance : trim, 500 points de code, vide donne null.
export function boundPaReason(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return Array.from(trimmed).slice(0, PA_REASON_MAX_LENGTH).join("");
}
