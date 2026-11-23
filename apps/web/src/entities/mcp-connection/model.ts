import type { McpConnectionDto } from "@kessel/shared";

// Libellés de la page « Assistants connectés » (MCP-04, D-04). Logique pure : le serveur filtre et trie la liste.

export function rightsLabel(_readOnly: boolean): string {
  return "";
}

export function userCellLabel(_connection: McpConnectionDto, _currentUserId: string): string {
  return "";
}

export function formatConnectionDate(_iso: string): string {
  return "";
}

export function lastUsedLabel(_iso: string | null): string {
  return "";
}
