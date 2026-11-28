import { MCP_ERROR_CODE, sanitizeUntrustedText } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";

// Logique pure du consentement OAuth (MCP-04, D-01, D-02, D-03, D-11). Elle met en forme ce que l'API renvoie :
// aucun rôle, aucune portée ni aucune organisation n'est calculé ici, l'API reste l'autorité.

const CLIENT_NAME_MAX_CHARS = 60;
// Liste d'autorisation (05 IN-08, 07.1 WR-06) : https vers n'importe quel hôte, http seulement vers la boucle locale
// que l'enregistrement accepte déjà. new URL() rend l'hôte IPv6 entre crochets.
const LOOPBACK_HOSTNAMES: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];

/** Nom de repli d'une application sans nom lisible, dans la langue active. */
export function unknownClientName(): string {
  return i18n.t("consent:client.unknown");
}

export type ConsentRole = "owner" | "member" | "viewer";

export interface ConsentRights {
  readRight: string;
  writeRights: string[];
  readOnlyForced: boolean;
  forcedReason: string | null;
}

function writeRights(): string[] {
  return [
    i18n.t("consent:scopes.write.drafts"),
    i18n.t("consent:scopes.write.edit"),
    i18n.t("consent:scopes.write.ai"),
  ];
}

// Tableau dont chaque case est lue à l'appel (getter) : la liste suit la langue active sans changer de nom ni de forme.
function lazyList(...resolvers: Array<() => string>): readonly string[] {
  return Object.defineProperties(
    [] as string[],
    Object.fromEntries(resolvers.map((resolve, index) => [index, { enumerable: true, get: resolve }])),
  );
}

// Limites toujours affichées (D-11), quelle que soit la case « Lecture seule ».
export const NEVER_RIGHTS: readonly string[] = lazyList(
  () => i18n.t("consent:scopes.never.issue"),
  () => i18n.t("consent:scopes.never.other_org"),
  () => i18n.t("consent:scopes.never.beyond_rights"),
);

/** Nom déclaré par l'application, jamais vérifié : texte brut assaini, borné à 60 caractères. */
export function displayClientName(raw: string): string {
  const text = sanitizeUntrustedText(raw, CLIENT_NAME_MAX_CHARS).text.trim();
  return text === "" ? unknownClientName() : text;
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
  switch (role) {
    case "owner":
      return i18n.t("consent:roles.owner");
    case "member":
      return i18n.t("consent:roles.member");
    case "viewer":
      return i18n.t("consent:roles.viewer");
  }
}

/** Garde de défense avant `window.location.assign` : https (tout hôte) ou http vers la boucle locale uniquement, jamais d'adresse relative. */
export function isSafeRedirectUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol === "https:") return true;
    return protocol === "http:" && LOOPBACK_HOSTNAMES.includes(hostname);
  } catch {
    return false;
  }
}

export function consentRights(role: ConsentRole, requestedWrite: boolean): ConsentRights {
  const forcedReason =
    role === "viewer"
      ? i18n.t("consent:scopes.viewer_reason")
      : requestedWrite
        ? null
        : i18n.t("consent:scopes.read_only_request_reason");
  const readOnlyForced = forcedReason !== null;
  return {
    readRight: role === "owner" ? i18n.t("consent:scopes.read_owner") : i18n.t("consent:scopes.read_other"),
    writeRights: readOnlyForced ? [] : writeRights(),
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
