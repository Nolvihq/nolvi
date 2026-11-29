import { sanitizeUntrustedText } from "@kessel/shared";

// Bornes des réponses d'outils : un texte de tiers va à un modèle qui dispose d'autres outils (T-05-17).
export const MCP_FIELD_MAX_CHARS = 2000;
export const MCP_PAGE_SIZE = 50;
export const MCP_RESPONSE_MAX_CHARS = 50_000;

// Parcours récursif : chaque chaîne est assainie (caractères invisibles) et tronquée. Les clés ne sont pas saisies par des tiers.
// Tout objet est parcouru, pas seulement les objets ordinaires : un objet sans prototype ou une instance de classe ne
// contourne plus l'assainissement (05 IN-02, T-05-17). Une valeur qui porte un `toJSON` (Date, Decimal Prisma, Buffer,
// classe métier) est remplacée par ce que `toJSON` produit, lui-même assaini (07.1 WR-07) : `JSON.stringify` aurait
// appelé `toJSON` après coup et son texte ne serait jamais passé par l'assainissement. Date et Decimal deviennent une
// chaîne ISO et une chaîne décimale, que la sérialisation donnait déjà. Un objet reconstruit garde exactement les clés
// propres énumérables, c'est-à-dire ce que `JSON.stringify` sérialise.
export function sanitizeToolOutput(value: unknown): unknown {
  if (typeof value === "string") return sanitizeUntrustedText(value, MCP_FIELD_MAX_CHARS).text;
  if (Array.isArray(value)) return value.map(sanitizeToolOutput);
  if (value !== null && typeof value === "object") {
    const withToJson = value as { toJSON?: () => unknown };
    if (typeof withToJson.toJSON === "function") {
      const json = withToJson.toJSON();
      // Un toJSON qui rend l'objet lui-même : on parcourt ses clés plutôt que de boucler.
      if (json !== value) return sanitizeToolOutput(json);
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, sanitizeToolOutput(entry)]),
    );
  }
  return value;
}

export interface McpPage<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
}

// `page` part de 1 ; une valeur invalide retombe sur la première page.
export function paginate<T>(items: T[], page: number): McpPage<T> {
  const current = Number.isInteger(page) && page >= 1 ? page : 1;
  const start = (current - 1) * MCP_PAGE_SIZE;
  return {
    items: items.slice(start, start + MCP_PAGE_SIZE),
    page: current,
    pageSize: MCP_PAGE_SIZE,
    total: items.length,
    hasMore: start + MCP_PAGE_SIZE < items.length,
  };
}
