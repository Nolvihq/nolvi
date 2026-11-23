import { Injectable } from "@nestjs/common";
import { forOrg } from "@kessel/db";
import type { McpOutcome } from "./run-tool";

export interface McpAuditEntry {
  orgId: string;
  userId: string | null;
  connectionId: string | null;
  apiKeyId: string | null;
  tool: string;
  outcome: McpOutcome;
  targetId: string | null;
}

// Journal des écritures et refus de l'assistant (T-05-55). Jamais d'argument d'outil ni de contenu client :
// l'outil, l'appelant, l'issue et l'identifiant de l'objet touché suffisent à retracer une action.
@Injectable()
export class McpAuditService {
  async record(entry: McpAuditEntry): Promise<void> {
    const { orgId, ...fields } = entry;
    // orgId est injecté par forOrg (withOrgData) : il vient du principal, jamais des arguments.
    await forOrg(orgId).mcpAudit.create({ data: fields as never });
  }
}
