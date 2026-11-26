import type { EInvoiceConnectionDto } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";

// Fonctions pures de la carte de connexion à la plateforme agréée (06-UI-SPEC S1a, D-12).
// Le serveur reste l'autorité : on met en forme le DTO, on ne recalcule ni rôle, ni statut, ni périmètre.

// Phrase d'erreur par code connu : le message brut de la PA n'est jamais affiché (non stable, peut répéter des
// données). Tout code inconnu ou absent retombe sur la phrase générique.
const ERROR_KEYS: Record<string, string> = {
  INVALID_CREDENTIALS: "einvoicing:error.invalid_credentials",
  SIREN_MISMATCH: "einvoicing:error.siren_mismatch",
  UNSUPPORTED_COMPANY: "einvoicing:error.unsupported_company",
  UNAVAILABLE: "einvoicing:error.unavailable",
  NOT_CONFIGURED: "einvoicing:error.not_configured",
};

const UNKNOWN_ERROR_KEY = "einvoicing:error.unknown";

export function connectionErrorKey(code: string | undefined): string {
  if (code === undefined || !Object.prototype.hasOwnProperty.call(ERROR_KEYS, code)) return UNKNOWN_ERROR_KEY;
  return ERROR_KEYS[code] as string;
}

const SIREN_PATTERN = /^\d{9}$/;
const SIREN_GROUP_SIZE = 3;

// SIREN en 9 chiffres groupés par 3 ; une valeur qui n'a pas 9 chiffres est rendue telle quelle (jamais tronquée).
export function formatSiren(value: string | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (!SIREN_PATTERN.test(value)) return value;
  const groups: string[] = [];
  for (let start = 0; start < value.length; start += SIREN_GROUP_SIZE) {
    groups.push(value.slice(start, start + SIREN_GROUP_SIZE));
  }
  return groups.join(" ");
}

export type ConnectionCardState = "siren_missing" | "empty" | "connected" | "blocked";

// Le SIREN d'org manquant l'emporte : sans lui, aucune connexion n'est possible (le test compare au SIREN de l'org).
export function connectionCardState(dto: Pick<EInvoiceConnectionDto, "state" | "orgSiren">): ConnectionCardState {
  if (dto.orgSiren === null) return "siren_missing";
  if (dto.state === "connected") return "connected";
  if (dto.state === "blocked") return "blocked";
  return "empty";
}

// Erreur affichée dans la carte : uniquement des champs connus (code, SIREN), jamais le `message` du serveur ni de
// la plateforme (T-06-535). `during` distingue la connexion (rien n'est enregistré) du simple test.
export interface ConnectionCardError {
  during: "connect" | "test";
  code?: string;
  paSiren?: string;
  orgSiren?: string;
}

function stringField(body: object, key: string): string | undefined {
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

export function connectionErrorFrom(during: ConnectionCardError["during"], error: unknown): ConnectionCardError {
  const body = error instanceof ApiError ? error.body : undefined;
  if (typeof body !== "object" || body === null) return { during };
  return {
    during,
    code: stringField(body, "code"),
    paSiren: stringField(body, "paSiren"),
    orgSiren: stringField(body, "orgSiren"),
  };
}
