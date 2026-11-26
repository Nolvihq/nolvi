import { sanitizeUntrustedText, type McpConnectionDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { intlLocale } from "@/shared/lib/format";
import { toAppLanguage } from "@/shared/i18n/language";
import { displayClientName, unknownClientName } from "./consent";

// Libellés de la page « Assistants connectés » (MCP-04, D-04). Logique pure : le serveur filtre et trie la liste.

const NAME_TITLE_MAX_CHARS = 500;

// Même format que la page des clés API (settings-api) : « 12 nov. 2026, 14:05 ». Construit à l'appel dans la langue
// active (locale fournie par shared/lib/format), jamais à l'import, sinon il resterait figé dans la langue du chargement.
function connectionDateFormatter(): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(intlLocale(toAppLanguage(i18n.language)), {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Une connexion « complète » ne permet que de lire et de préparer des brouillons (D-01) : jamais d'émission.
export function rightsLabel(readOnly: boolean): string {
  return readOnly ? i18n.t("consent:connection.rights_read_only") : i18n.t("consent:connection.rights_read_drafts");
}

export function userCellLabel(connection: McpConnectionDto, currentUserId: string): string {
  return connection.userId === currentUserId
    ? i18n.t("consent:connection.user_you", { label: connection.userLabel })
    : connection.userLabel;
}

export function formatConnectionDate(iso: string): string {
  return connectionDateFormatter().format(new Date(iso));
}

export function lastUsedLabel(iso: string | null): string {
  return iso === null ? i18n.t("consent:connection.never_used") : formatConnectionDate(iso);
}

// Le nom est déclaré par l'application (jamais vérifié) : le title garde le texte assaini, sans la borne d'affichage.
export function assistantNameTitle(raw: string): string {
  const text = sanitizeUntrustedText(raw, NAME_TITLE_MAX_CHARS).text.trim();
  return text === "" ? unknownClientName() : text;
}

// Corps du dialogue de révocation : propre connexion, ou connexion d'un autre vue par l'owner.
export function revokeDialogBody(connection: McpConnectionDto, currentUserId: string): string {
  const name = displayClientName(connection.clientName);
  return connection.userId === currentUserId
    ? i18n.t("consent:connection.revoke_body_own", { name })
    : i18n.t("consent:connection.revoke_body_other", { name, label: connection.userLabel });
}
