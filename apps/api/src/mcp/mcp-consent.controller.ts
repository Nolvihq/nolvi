import { Body, Controller, Get, Inject, Post, Req } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { fromNodeHeaders } from "better-auth/node";
import type { IncomingMessage } from "node:http";
import type { auth } from "@kessel/auth";
import type { McpConsentContextDto, McpConsentResult } from "@kessel/shared";
import { ExemptFromRolesGuard } from "../rbac/roles.guard";
import { McpConsentDecisionDto } from "./dto/mcp-consent-decision.dto";
import { McpConsentService } from "./mcp-consent.service";

// Consentement des connecteurs d'assistants (MCP-04). Session web requise (AuthGuard global) : c'est la décision
// d'une personne, pas celle de l'application. Les erreurs métier portent `{ code }` (MCP_DISABLED, NO_ORGANIZATION,
// CONSENT_INVALID) ; la page /consent (plan 12) les traduit.
// Exempté du RolesGuard global : McpConsentService refait le contrôle (membre de l'org active, sinon NO_ORGANIZATION)
// et un lecteur peut consentir, mais seulement en lecture seule (T-05-21).
@Controller("api/mcp")
@ExemptFromRolesGuard()
export class McpConsentController {
  constructor(@Inject(McpConsentService) private readonly consent: McpConsentService) {}

  // La requête transmise est celle reçue par /consent, telle quelle (signée par le plugin) : on relit la chaîne brute.
  @Get("consent-context")
  context(@Session() session: UserSession<typeof auth>, @Req() req: IncomingMessage): Promise<McpConsentContextDto> {
    const rawQuery = new URL(req.url ?? "", "http://kessel.local").search.slice(1);
    return this.consent.context(session, rawQuery);
  }

  @Post("consent")
  decide(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: McpConsentDecisionDto,
    @Req() req: IncomingMessage,
  ): Promise<McpConsentResult> {
    return this.consent.decide(session, fromNodeHeaders(req.headers), dto);
  }
}
