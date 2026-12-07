import { Logger } from "@nestjs/common";
import type { McpAuditService } from "../mcp/mcp-audit.service";

// Audit des écritures par clé API v1 (MD-03). Même journal que l'outil MCP (table McpAudit, jamais d'argument ni de
// contenu client) : l'outil, le créateur, la clé, l'issue et l'identifiant de l'objet touché suffisent à retracer une
// action de clé. Les noms d'outil portent le préfixe `v1.` pour les distinguer de ceux de l'assistant.
export const V1_AUDIT_TOOLS = { logTime: "v1.log_time", patchDeal: "v1.patch_deal" } as const;

const logger = new Logger("V1Audit");

export interface V1WriteAudit {
  orgId: string;
  userId: string | null;
  apiKeyId: string | null;
  tool: (typeof V1_AUDIT_TOOLS)[keyof typeof V1_AUDIT_TOOLS];
  targetId: string;
}

// Appelé APRÈS l'écriture réussie. Un journal en échec ne défait pas l'écriture déjà faite et ne change pas la réponse
// (même règle que runTool côté MCP) : l'échec est journalisé sans argument ni contenu.
export async function recordV1Write(audit: McpAuditService, entry: V1WriteAudit): Promise<void> {
  try {
    await audit.record({ ...entry, connectionId: null, outcome: "OK" });
  } catch (error) {
    logger.error(`Audit de ${entry.tool} en échec (${error instanceof Error ? error.name : typeof error}).`);
  }
}
