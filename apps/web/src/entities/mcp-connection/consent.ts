import { MCP_ERROR_CODE, sanitizeUntrustedText } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";

// Logique pure du consentement OAuth (MCP-04, D-01, D-02, D-03, D-11). Elle met en forme ce que l'API renvoie :
// aucun rôle, aucune portée ni aucune organisation n'est calculé ici, l'API reste l'autorité.

const CLIENT_NAME_MAX_CHARS = 60;
const FORBIDDEN_REDIRECT_PROTOCOLS: readonly string[] = ["javascript:", "data:", "vbscript:", "file:", "blob:"];

export const UNKNOWN_CLIENT_NAME = "Une application inconnue";

export type ConsentRole = "owner" | "member" | "viewer";

export interface ConsentRights {
  readRight: string;
  writeRights: string[];
  readOnlyForced: boolean;
  forcedReason: string | null;
}

const OWNER_READ_RIGHT = "Lire les propositions, projets, factures, temps et la rentabilité de l'organisation.";
const OTHER_READ_RIGHT = "Lire les propositions, projets et factures, ainsi que vos propres saisies de temps.";
const WRITE_RIGHTS: readonly string[] = [
  "Préparer des brouillons : propositions, saisies de temps, factures.",
  "Modifier ces brouillons tant qu'ils ne sont ni envoyés, ni signés, ni émis.",
  "Générer une proposition avec l'IA de Kessel, si elle est activée pour l'organisation (décompté de votre quota IA).",
];

// Limites toujours affichées (D-11), quelle que soit la case « Lecture seule ».
export const NEVER_RIGHTS: readonly string[] = [
  "Émettre, envoyer, signer, supprimer ni transmettre un document à une plateforme agréée : ces actions restent dans Kessel.",
  "Accéder à une autre organisation que celle-ci.",
  "Aller au-delà de vos propres droits.",
];

const VIEWER_REASON = "Votre rôle de lecteur ne permet que la lecture.";
const READ_ONLY_REQUEST_REASON = "L'application demande uniquement la lecture.";

const ROLE_LABEL: Readonly<Record<ConsentRole, string>> = {
  owner: "Propriétaire",
  member: "Membre",
  viewer: "Lecteur",
};

/** Nom déclaré par l'application, jamais vérifié : texte brut assaini, borné à 60 caractères. */
export function displayClientName(raw: string): string {
  const text = sanitizeUntrustedText(raw, CLIENT_NAME_MAX_CHARS).text.trim();
  return text === "" ? UNKNOWN_CLIENT_NAME : text;
}

/** Hôte (avec port) de l'URL de retour : la seule information de confiance de l'écran. Null si illisible ou sans hôte. */
export function redirectHost(redirectUri: string): string | null {
  try {
    const { host } = new URL(redirectUri);
    return host === "" ? null : host;
  } catch {
    return null;
  }
}

export function roleLabel(role: ConsentRole): string {
  return ROLE_LABEL[role];
}

/** Garde de défense avant `window.location.assign` : jamais de schéma exécutable ni d'adresse relative. */
export function isSafeRedirectUrl(url: string): boolean {
  try {
    return !FORBIDDEN_REDIRECT_PROTOCOLS.includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function consentRights(role: ConsentRole, requestedWrite: boolean): ConsentRights {
  const forcedReason = role === "viewer" ? VIEWER_REASON : requestedWrite ? null : READ_ONLY_REQUEST_REASON;
  const readOnlyForced = forcedReason !== null;
  return {
    readRight: role === "owner" ? OWNER_READ_RIGHT : OTHER_READ_RIGHT,
    writeRights: readOnlyForced ? [] : [...WRITE_RIGHTS],
    readOnlyForced,
    forcedReason,
  };
}

// Le web n'affiche jamais un message du serveur : il lit le seul `code` du corps d'erreur (contrat du plan 06).
function errorCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const body = error.body;
  if (typeof body !== "object" || body === null) return null;
  const code = (body as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

const HTTP_SERVER_ERROR = 500;

export type ConsentLoadState = "loading" | "ready" | "invalid" | "no-org" | "network-error" | "unknown-error";
export type ConsentSubmitFailure = "disabled" | "invalid" | "no-org" | "submit-error";

export interface ConsentLoadInput {
  hasQuery: boolean;
  isPending: boolean;
  hasData: boolean;
  error: unknown;
}

/** État du chargement de la demande. Sans requête signée : demande invalide, sans appel au serveur (échec fermé). */
export function consentLoadState({ hasQuery, isPending, hasData, error }: ConsentLoadInput): ConsentLoadState {
  if (!hasQuery) return "invalid";
  if (isPending) return "loading";
  if (hasData) return "ready";
  const code = errorCode(error);
  if (code === MCP_ERROR_CODE.CONSENT_INVALID) return "invalid";
  if (code === MCP_ERROR_CODE.NO_ORGANIZATION) return "no-org";
  const isNetworkFailure = !(error instanceof ApiError) || error.status >= HTTP_SERVER_ERROR;
  return isNetworkFailure ? "network-error" : "unknown-error";
}

/** Échec de la décision : les codes connus changent d'écran, tout autre échec garde le bloc d'erreur et les boutons. */
export function consentSubmitFailure(error: unknown): ConsentSubmitFailure {
  const code = errorCode(error);
  if (code === MCP_ERROR_CODE.MCP_DISABLED) return "disabled";
  if (code === MCP_ERROR_CODE.CONSENT_INVALID) return "invalid";
  if (code === MCP_ERROR_CODE.NO_ORGANIZATION) return "no-org";
  return "submit-error";
}
