import { sanitizeUntrustedText, type McpConnectionDto } from "@kessel/shared";
import { displayClientName, UNKNOWN_CLIENT_NAME } from "./consent";

// Libellés de la page « Assistants connectés » (MCP-04, D-04). Logique pure : le serveur filtre et trie la liste.

const NEVER_USED = "Jamais utilisée";
const NAME_TITLE_MAX_CHARS = 500;

// Même format que la page des clés API (settings-api) : « 12 nov. 2026, 14:05 ».
const dateTimeFormatter = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

// Une connexion « complète » ne permet que de lire et de préparer des brouillons (D-01) : jamais d'émission.
export function rightsLabel(readOnly: boolean): string {
  return readOnly ? "Lecture seule" : "Lecture et brouillons";
}

export function userCellLabel(connection: McpConnectionDto, currentUserId: string): string {
  return connection.userId === currentUserId ? `${connection.userLabel} (vous)` : connection.userLabel;
}

export function formatConnectionDate(iso: string): string {
  return dateTimeFormatter.format(new Date(iso));
}

export function lastUsedLabel(iso: string | null): string {
  return iso === null ? NEVER_USED : formatConnectionDate(iso);
}

// Le nom est déclaré par l'application (jamais vérifié) : le title garde le texte assaini, sans la borne d'affichage.
export function assistantNameTitle(raw: string): string {
  const text = sanitizeUntrustedText(raw, NAME_TITLE_MAX_CHARS).text.trim();
  return text === "" ? UNKNOWN_CLIENT_NAME : text;
}

// Corps du dialogue de révocation : propre connexion, ou connexion d'un autre vue par l'owner.
export function revokeDialogBody(connection: McpConnectionDto, currentUserId: string): string {
  const name = displayClientName(connection.clientName);
  const account = connection.userId === currentUserId ? "votre compte" : `le compte de ${connection.userLabel}`;
  return `${name} ne pourra plus accéder à Kessel avec ${account}. L'accès est coupé immédiatement. Les brouillons déjà créés sont conservés.`;
}
