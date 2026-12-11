import { createParamDecorator, ExecutionContext, ForbiddenException } from "@nestjs/common";
import { toMcpRole } from "../mcp/mcp-principal";
import { getMemberRole } from "../rbac/member-role";
import type { RequestWithApiOrg } from "./guards/api-key.guard";

// Créateur d'une clé API v1 (INT-01) : qui a créé la clé, et son rôle ACTUEL dans l'organisation.
//
// Une clé survit à son créateur : il peut avoir quitté l'organisation ou changé de rôle depuis. Le rôle est donc
// relu dans la table `member` à CHAQUE appel (jamais mis en cache, jamais figé dans la clé), sur TOUTES les routes
// /api/v1 authentifiées par clé (décision d'Anis du 2026-12-07). Les règles reprennent McpAuthGuard.apiKeyPrincipal :
//   - clé sans utilisateur (clé historique) : acceptée seulement si la route l'autorise (allowLegacy) ;
//   - créateur qui n'est plus membre : 403 api.v1.creator_not_member ;
//   - créateur lecteur : refusé en 403 api.v1.viewer_creator sauf si la route l'autorise (allowViewer) ;
//   - sinon rôle normalisé par toMcpRole (owner, member ou viewer).
//
// allowLegacy et allowViewer sont obligatoires, sans valeur par défaut : chaque route déclare si elle lit ou écrit.
// Les lectures passent allowLegacy et allowViewer true (parité avec le garde MCP), les écritures les passent toutes deux
// false : une clé historique sans utilisateur ne peut plus écrire.
//
// Fail closed : une erreur de lecture du rôle se propage (aucun try/catch), la requête échoue.

export type ApiKeyCreator = {
  userId: string | null;
  role: "owner" | "member" | "viewer" | null;
};

/** @ApiKeyUser() — créateur de la clé (null si clé historique), posé par ApiKeyGuard. */
export const ApiKeyUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): string | null => {
  const req = ctx.switchToHttp().getRequest<RequestWithApiOrg>();
  return req.apiKeyUserId ?? null;
});

/** @ApiKeyId() — identifiant de la ligne ApiKey (null si absent), posé par ApiKeyGuard : sert à l'audit des écritures. */
export const ApiKeyId = createParamDecorator((_data: unknown, ctx: ExecutionContext): string | null => {
  const req = ctx.switchToHttp().getRequest<RequestWithApiOrg>();
  return req.apiKeyId ?? null;
});

export async function requireApiKeyCreator(
  orgId: string,
  creatorUserId: string | null,
  opts: { allowLegacy: boolean; allowViewer: boolean },
): Promise<ApiKeyCreator> {
  if (creatorUserId === null) {
    if (opts.allowLegacy) return { userId: null, role: null };
    throw new ForbiddenException({ i18nKey: "api.v1.legacy_key_no_user" });
  }

  const memberRole = await getMemberRole(orgId, creatorUserId);
  if (memberRole === null) throw new ForbiddenException({ i18nKey: "api.v1.creator_not_member" });

  const role = toMcpRole(memberRole);
  if (role === "viewer" && !opts.allowViewer) throw new ForbiddenException({ i18nKey: "api.v1.viewer_creator" });
  return { userId: creatorUserId, role };
}
