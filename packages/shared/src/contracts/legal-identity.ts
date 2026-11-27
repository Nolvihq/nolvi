// Identité légale requise à l'émission d'une facture (Phase 6 v1.2, D-08/D-09 ; étendue v1.3 P2 et P7).
// Règle pure, source unique API (autorité) + web (checklist). TypeScript pur (FOUND-05) : le seul import est
// `isValidSirenSiret` du même package, un seul validateur SIREN/SIRET côté front et côté back.
// FX-03/D-GAP-03 : un Factur-X FAILED pour donnée manquante est définitif, d'où le blocage
// en amont de l'émission plutôt qu'une correction après coup.
//
// Deux groupes d'items (P7, D-06 à D-08) : `legal` (toujours, quand l'appelant fournit l'entrée) et
// `transmission` (seulement si `options.transmissionRules` est vrai). Chaque item porte aussi un `kind` :
// `missing` (champ vide) ou `invalid` (champ présent mais rejeté par une PA ou un validateur Factur-X).
// Contrat opt-in : une règle nouvelle porte sur une clé que l'appelant doit fournir (vatRegime, lineCount,
// requireDueDate, options.transmissionRules). Attention : un appelant qui passe une ligne Prisma entière
// fournit déjà vatRegime et routingAddress, et est donc contrôlé par R5 et R6. L'avoir passe vatRegime à null :
// la facture d'origine a déjà franchi R5, et l'avoir est la seule voie de correction légale (G-07-15). L'avoir et
// l'acompte automatique passent routingAddress à null : à l'émission, seule une surcharge de routage valide est
// figée (`effectiveRoutingOverride`), une surcharge périmée n'est donc jamais portée par le document. R5 (numéro de
// TVA d'un vendeur NORMAL, EN16931 BR-S-02) reste exigé pour l'acompte automatique : le manque le bascule en brouillon D-02.

import { parisToday } from "./profitability";
import { isValidSirenSiret } from "./timetrack";

// Délai de paiement supplétif de l'article L441-10 I du Code de commerce : 30 jours après la réception de la facture.
const DEFAULT_PAYMENT_TERM_DAYS = 30;

/**
 * Échéance préremplie (D-16) : jour de Paris de `now` + 30 jours calendaires, à minuit UTC (même convention que le
 * `paidAt` manuel). Une valeur saisie est conservée telle quelle, la mise à jour d'un brouillon ne la recalcule jamais.
 */
export function defaultDueDate(now: Date): Date {
  const due = new Date(`${parisToday(now)}T00:00:00.000Z`);
  due.setUTCDate(due.getUTCDate() + DEFAULT_PAYMENT_TERM_DAYS);
  return due;
}

/**
 * WR-01 : le préremplissage date de la création du brouillon, or D-16 le veut à « jour d'émission + 30 jours ».
 * Une échéance qui vaut encore exactement le préremplissage de la création n'a jamais été touchée par l'owner :
 * elle suit le jour d'émission dès que celui-ci est plus tardif (sinon la facture naît avec un délai inférieur
 * aux 30 jours supplétifs, voire déjà en retard). Une valeur saisie (différente du préremplissage) n'est jamais
 * modifiée. Renvoie la nouvelle échéance, ou null si inchangée. Source unique de l'émission, de la garde API,
 * de la checklist web et de l'aide du formulaire de brouillon.
 */
export function refreshStalePrefilledDueDate(createdAt: Date, dueDate: Date | null, now: Date): Date | null {
  if (dueDate === null || Number.isNaN(createdAt.getTime()) || Number.isNaN(dueDate.getTime())) return null;
  const isUntouchedPrefill = dueDate.getTime() === defaultDueDate(createdAt).getTime();
  const refreshed = defaultDueDate(now);
  return isUntouchedPrefill && refreshed.getTime() > dueDate.getTime() ? refreshed : null;
}

export type LegalScope = "seller" | "buyer" | "invoice";

export type LegalField =
  | "siret"
  | "siren"
  | "legalStreet"
  | "legalPostalCode"
  | "legalCity"
  | "legalCountry"
  | "client"
  | "street"
  | "postalCode"
  | "city"
  | "country"
  | "operationCategory"
  | "vatNumber"
  | "routingAddress"
  | "dueDate"
  | "lines";

/** `missing` : champ vide. `invalid` : champ présent mais rejeté. Absent = `missing`. */
export type LegalItemKind = "missing" | "invalid";

/** `legal` : bloque toujours l'émission. `transmission` : seulement si les règles de transmission s'appliquent. Absent = `legal`. */
export type LegalItemGroup = "legal" | "transmission";

export interface MissingLegalField {
  scope: LegalScope;
  field: LegalField;
  kind?: LegalItemKind;
  group?: LegalItemGroup;
}

export interface LegalChecklistOptions {
  transmissionRules?: boolean;
  /** Jour d'émission à Paris, `YYYY-MM-DD`. */
  today?: string;
}

export interface SellerLegalIdentity {
  siret?: string | null;
  legalStreet?: string | null;
  legalPostalCode?: string | null;
  legalCity?: string | null;
  legalCountry?: string | null;
  /** Régime TVA : le numéro de TVA n'est exigé que si l'appelant le fournit et qu'il vaut NORMAL (D-07). */
  vatRegime?: string | null;
  vatNumber?: string | null;
  routingAddress?: string | null;
}

export interface BuyerLegalIdentity {
  siren?: string | null;
  isPublicEntity?: boolean | null;
  country?: string | null;
  street?: string | null;
  postalCode?: string | null;
  city?: string | null;
  routingAddress?: string | null;
}

export interface InvoiceLegalIdentity {
  operationCategory?: string | null;
  lineCount?: number;
  dueDate?: string | null;
  /** Décidé par l'appelant (acompte payé, net à payer nul = faux) : la règle ne l'infère jamais. */
  requireDueDate?: boolean;
}

/** Code d'erreur stable du 400 renvoyé par l'API quand l'identité est incomplète. */
export const LEGAL_IDENTITY_INCOMPLETE = "LEGAL_IDENTITY_INCOMPLETE" as const;

export const LEGAL_IDENTITY_INCOMPLETE_MESSAGE = "Identité légale incomplète : émission impossible.";

/** Clé de catalogue API (domain.json) du même message : posée au site de levée, jamais dans le corps renvoyé. */
export const LEGAL_IDENTITY_INCOMPLETE_KEY = "domain.legal_identity.incomplete";

export interface LegalIdentityIncompleteBody {
  statusCode: 400;
  error: string;
  message: string;
  code: typeof LEGAL_IDENTITY_INCOMPLETE;
  missing: MissingLegalField[];
}

export const SIREN_DIGITS = 9;
export const SIRET_DIGITS = 14;
export const ROUTING_ADDRESS_MAX_LENGTH = 125;
/** SIREN suivi d'au plus 2 suffixes séparés par `_` (BR-FR-21/22) ; `_` exclu de la classe, sinon `a_b_c` passerait. */
export const ROUTING_ADDRESS_PATTERN = /^\d{9}(_[A-Za-z0-9.-]{1,100}){0,2}$/;

/** Pays par défaut côté DB quand l'acheteur n'en précise pas. */
export const DEFAULT_LEGAL_COUNTRY = "FR";

/** Valeurs (en majuscules) désignant la France dans le champ pays de l'acheteur (ISO 2, ISO 3, libellé). */
const FRENCH_COUNTRY_ALIASES: ReadonlySet<string> = new Set([DEFAULT_LEGAL_COUNTRY, "FRA", "FRANCE"]);

/** Catégories d'opération pour lesquelles l'option TVA sur les débits a un effet (D-09). */
const VAT_ON_DEBITS_CATEGORIES: ReadonlySet<string> = new Set(["SERVICES", "MIXED"]);

const SELLER_FIELDS = [
  "siret",
  "legalStreet",
  "legalPostalCode",
  "legalCity",
  "legalCountry",
] as const satisfies readonly (keyof SellerLegalIdentity)[];

const BUYER_ADDRESS_FIELDS = [
  "street",
  "postalCode",
  "city",
  "country",
] as const satisfies readonly (keyof BuyerLegalIdentity)[];

function isBlank(value: string | null | undefined): boolean {
  return value == null || value.trim() === "";
}

/** Chiffres d'un identifiant saisi (espaces, points, tirets tolérés) ; chaîne vide si autre caractère. */
function digitsOf(value: string | null | undefined): string {
  if (value == null) return "";
  const stripped = value.replace(/[\s.-]/g, "");
  return /^\d+$/.test(stripped) ? stripped : "";
}

function hasExactDigits(value: string | null | undefined, count: number): boolean {
  return digitsOf(value).length === count;
}

/** SIREN (9 premiers chiffres) d'un SIREN ou SIRET ; null si moins de 9 chiffres (D-01). */
export function deriveSiren(value: string | null | undefined): string | null {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits.length >= SIREN_DIGITS ? digits.slice(0, SIREN_DIGITS) : null;
}

/**
 * Adresse de routage (BT-34/BT-49) : surcharge si renseignée, sinon SIREN nu (D-10).
 * Jamais de préfixe Peppol (rejeté par BR-FR-23).
 */
export function deriveRoutingAddress(p: { siren: string | null | undefined; override?: string | null }): string | null {
  const override = p.override?.trim();
  if (override) return override;
  return deriveSiren(p.siren);
}

/**
 * G-07-15 : surcharge d'adresse de routage à figer à l'émission. Une surcharge périmée (autre SIREN que le porteur,
 * motif invalide, trop longue) ou sans identifiant de référence n'est jamais figée : elle vaut null, le document
 * porte alors le SIREN nu (D-10) dérivé côté lecture, que le validateur Factur-X et la PA acceptent. Une surcharge
 * valide est renvoyée rognée. `sirenOrSiret` est le SIREN ou le SIRET du porteur.
 */
export function effectiveRoutingOverride(
  override: string | null | undefined,
  sirenOrSiret: string | null | undefined,
): string | null {
  if (isBlank(override)) return null;
  const trimmed = override!.trim();
  return isValidRoutingAddress(trimmed, sirenOrSiret) ? trimmed : null;
}

/**
 * WR-01 : neutralise R6 seule (adresse de routage). L'émission ne fige qu'une surcharge valide
 * (`effectiveRoutingOverride`), donc une surcharge périmée ne bloque pas l'acompte automatique : elle ne doit ni le
 * basculer en brouillon D-02 (G-07-15), ni alerter l'éditeur à la signature de la proposition. R5 n'est pas touchée :
 * le numéro de TVA d'un vendeur NORMAL est exigé (BR-S-02). Un seul point d'application pour l'acompte et sa lecture
 * préalable, vendeur et acheteur. Renvoie une copie.
 */
export function withoutStaleRoutingRule<T extends { routingAddress?: string | null }>(row: T): T {
  return { ...row, routingAddress: null };
}

export function isValidRoutingAddress(value: string, siren: string | null | undefined): boolean {
  const siren9 = deriveSiren(siren);
  if (siren9 === null) return false;
  return value.length <= ROUTING_ADDRESS_MAX_LENGTH && ROUTING_ADDRESS_PATTERN.test(value) && value.startsWith(siren9);
}

/** Pays vide ou null = France (défaut DB). */
export function isFrenchLegalCountry(country: string | null | undefined): boolean {
  if (isBlank(country)) return true;
  return FRENCH_COUNTRY_ALIASES.has(country!.trim().toUpperCase());
}

/**
 * D-09, seule implémentation : l'option débits est portée par la facture si elle est active,
 * le régime est NORMAL et la catégorie est services ou mixte.
 */
export function isVatOnDebitsApplicable(p: {
  vatOnDebits: boolean | null | undefined;
  vatRegime: string | null | undefined;
  operationCategory: string | null | undefined;
}): boolean {
  return p.vatOnDebits === true && p.vatRegime === "NORMAL" && VAT_ON_DEBITS_CATEGORIES.has(p.operationCategory ?? "");
}

export function legalIdentityIncompleteBody(missing: MissingLegalField[]): LegalIdentityIncompleteBody {
  return {
    statusCode: 400,
    error: "Bad Request",
    message: LEGAL_IDENTITY_INCOMPLETE_MESSAGE,
    code: LEGAL_IDENTITY_INCOMPLETE,
    missing,
  };
}

function missingItem(scope: LegalScope, field: LegalField): MissingLegalField {
  return { scope, field, kind: "missing", group: "legal" };
}

function invalidItem(scope: LegalScope, field: LegalField): MissingLegalField {
  return { scope, field, kind: "invalid", group: "legal" };
}

/** Surcharge d'adresse de routage renseignée mais rejetée par BR-FR-21/22/23 (SIREN du porteur en préfixe). */
function isRoutingOverrideInvalid(override: string | null | undefined, siren: string | null | undefined): boolean {
  return !isBlank(override) && !isValidRoutingAddress(override!.trim(), siren);
}

function sellerItems(org: SellerLegalIdentity | null): MissingLegalField[] {
  const items: MissingLegalField[] = [];
  for (const field of SELLER_FIELDS) {
    if (field === "siret") {
      // Absent = manquant ; présent mais pas 14 chiffres = invalide (R1).
      if (isBlank(org?.siret)) items.push(missingItem("seller", field));
      else if (!hasExactDigits(org?.siret, SIRET_DIGITS)) items.push(invalidItem("seller", field));
    } else if (isBlank(org?.[field])) {
      items.push(missingItem("seller", field));
    }
  }
  // R5 (EN16931 BR-S-02) : opt-in, seul un appelant qui fournit vatRegime est contrôlé.
  if (org?.vatRegime === "NORMAL" && isBlank(org.vatNumber)) items.push(missingItem("seller", "vatNumber"));
  // R6 vendeur : le SIREN de référence est celui du SIRET du vendeur.
  // G-07-16 : sans SIRET, aucun SIREN de référence : seul le SIRET manquant est signalé.
  if (!isBlank(org?.siret) && isRoutingOverrideInvalid(org?.routingAddress, org?.siret)) {
    items.push(invalidItem("seller", "routingAddress"));
  }
  return items;
}

function buyerItems(client: BuyerLegalIdentity | null): MissingLegalField[] {
  if (client === null) return [missingItem("buyer", "client")];

  const items: MissingLegalField[] = [];
  for (const field of BUYER_ADDRESS_FIELDS) {
    if (isBlank(client[field])) items.push(missingItem("buyer", field));
  }

  // WR-09 : un acheteur français saisi "France" ou "FRA" reste soumis à l'exigence SIREN.
  if (isFrenchLegalCountry(client.country)) {
    if (client.isPublicEntity === true) {
      if (!hasExactDigits(client.siren, SIRET_DIGITS)) items.push(missingItem("buyer", "siret"));
    } else if (isBlank(client.siren)) {
      items.push(missingItem("buyer", "siren"));
    }
  }
  // R6 acheteur : la surcharge doit commencer par le SIREN de l'acheteur.
  // G-07-16 : sans SIREN, aucun préfixe de référence : seul l'identifiant manquant est signalé.
  if (!isBlank(client.siren) && isRoutingOverrideInvalid(client.routingAddress, client.siren)) {
    items.push(invalidItem("buyer", "routingAddress"));
  }
  return items;
}

function invoiceItems(invoice: InvoiceLegalIdentity | undefined): MissingLegalField[] {
  if (invoice === undefined) return [];

  const items: MissingLegalField[] = [];
  // La clé doit être présente : un brouillon d'acompte ne passe pas la catégorie (U-08).
  if (Object.prototype.hasOwnProperty.call(invoice, "operationCategory") && isBlank(invoice.operationCategory)) {
    items.push(missingItem("invoice", "operationCategory"));
  }
  if (invoice.lineCount !== undefined && invoice.lineCount < 1) items.push(missingItem("invoice", "lines"));
  // D-16 : l'appelant décide de l'exemption (acompte payé, net nul), jamais cette fonction (Pitfall 8).
  if (invoice.requireDueDate === true && isBlank(invoice.dueDate)) items.push(missingItem("invoice", "dueDate"));
  return items;
}

function transmissionItems(
  client: BuyerLegalIdentity | null,
  invoice: InvoiceLegalIdentity | undefined,
  options: LegalChecklistOptions,
): MissingLegalField[] {
  const items: MissingLegalField[] = [];
  // R9 (BR-FR-CO-07) : le préremplissage D-16 devient périmé sur un brouillon ancien ; comparaison sur le jour.
  if (
    invoice?.requireDueDate === true &&
    !isBlank(invoice.dueDate) &&
    options.today !== undefined &&
    invoice.dueDate!.slice(0, 10) < options.today
  ) {
    items.push({ scope: "invoice", field: "dueDate", kind: "invalid", group: "transmission" });
  }
  // R10 : SIREN/SIRET d'un acheteur français non public (le public est couvert par la règle SIRET 14 chiffres).
  if (
    client !== null &&
    isFrenchLegalCountry(client.country) &&
    client.isPublicEntity !== true &&
    !isBlank(client.siren) &&
    !isValidSirenSiret(digitsOf(client.siren))
  ) {
    items.push({ scope: "buyer", field: "siren", kind: "invalid", group: "transmission" });
  }
  return items;
}

/**
 * Liste les champs d'identité légale manquants ou invalides pour émettre une facture.
 * Vendeur : SIRET 14 chiffres + 4 champs d'adresse. Acheteur : 4 champs d'adresse, plus SIREN si FR
 * (SIRET 14 chiffres si entité publique). Facture : catégorie d'opération si la clé est fournie, échéance
 * si `requireDueDate`. Absence de client : un seul manquant `client`. Ordre : vendeur, acheteur, facture.
 * La livraison et l'option débits ne sont jamais bloquantes (D-12, D-09).
 * Les items du groupe transmission (échéance passée, SIREN acheteur au contrôle invalide) ne sortent que si
 * `options.transmissionRules` est vrai, après tous les items legal.
 */
export function computeLegalChecklist(
  org: SellerLegalIdentity | null,
  client: BuyerLegalIdentity | null,
  invoice?: InvoiceLegalIdentity,
  options?: LegalChecklistOptions,
): MissingLegalField[] {
  const legal = [...sellerItems(org), ...buyerItems(client), ...invoiceItems(invoice)];
  if (options?.transmissionRules !== true) return legal;
  return [...legal, ...transmissionItems(client, invoice, options)];
}
