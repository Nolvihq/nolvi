import { SIREN_DIGITS, SIRET_DIGITS, deriveRoutingAddress, deriveSiren } from "@kessel/shared";

// Lecture tolérante des snapshots figés (vendeur/acheteur) partagée par le payload Factur-X et le PDF.
// Snapshots v1.2 : clé `siren` à 9 ou 14 chiffres (un SIRET y était parfois stocké) ; snapshots récents :
// `siret` côté vendeur. Une seule dérivation (deriveSiren / deriveRoutingAddress de @kessel/shared).

export interface SellerLegalView {
  siret: string | null;
  siren: string | null;
  routingAddress: string | null;
  vatOnDebits: boolean;
}

export interface BuyerLegalView {
  siret: string | null;
  siren: string | null;
  routingAddress: string | null;
  isPublicEntity: boolean;
}

function asRecord(snapshot: unknown): Record<string, unknown> {
  return typeof snapshot === "object" && snapshot !== null ? (snapshot as Record<string, unknown>) : {};
}

function str(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function digitsOfLength(value: string | null, length: number): string | null {
  if (value == null) return null;
  const digits = value.replace(/\D/g, "");
  return digits.length === length ? digits : null;
}

function readIdentifiers(
  record: Record<string, unknown>,
  siretKey: string | null,
): { siret: string | null; siren: string | null; routingAddress: string | null } {
  const legacy = str(record, "siren");
  const siret =
    (siretKey ? digitsOfLength(str(record, siretKey), SIRET_DIGITS) : null) ?? digitsOfLength(legacy, SIRET_DIGITS);
  const siren = deriveSiren(siret ?? digitsOfLength(legacy, SIREN_DIGITS));
  const routingAddress = siren ? deriveRoutingAddress({ siren, override: str(record, "routingAddress") }) : null;
  return { siret, siren, routingAddress };
}

export function readSellerLegal(snapshot: unknown): SellerLegalView {
  const record = asRecord(snapshot);
  return { ...readIdentifiers(record, "siret"), vatOnDebits: record.vatOnDebits === true };
}

export function readBuyerLegal(snapshot: unknown): BuyerLegalView {
  const record = asRecord(snapshot);
  return { ...readIdentifiers(record, null), isPublicEntity: record.isPublicEntity === true };
}
