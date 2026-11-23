import type { McpConnectionDto } from "@kessel/shared";

// Libellés de la page « Assistants connectés » (MCP-04, D-04). Logique pure : le serveur filtre et trie la liste.

const NEVER_USED = "Jamais utilisée";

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

export function assistantNameTitle(_raw: string): string {
  return "";
}

export function revokeDialogBody(_connection: McpConnectionDto, _currentUserId: string): string {
  return "";
}
