import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { getMemberRole } from "./member-role";

// Interface interne pour les propriétés injectées sur la requête NestJS.
interface BetterAuthRequest {
  session?: {
    session?: { activeOrganizationId?: string };
    user?: { id?: string };
  };
  method?: string;
}

const ROLES_GUARD_EXEMPT_KEY = "ROLES_GUARD_EXEMPT";

/**
 * Exempte une route du contrôle viewer / org active de ce guard. Réservé aux routes qui refont elles-mêmes le
 * contrôle d'appartenance et de rôle (consentement MCP : un lecteur peut consentir, en lecture seule ; un compte
 * sans org active reçoit un refus explicite NO_ORGANIZATION).
 */
export const ExemptFromRolesGuard = (): MethodDecorator & ClassDecorator => SetMetadata(ROLES_GUARD_EXEMPT_KEY, true);

// Méthodes HTTP qui modifient des données — soumises au contrôle viewer.
const WRITE_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

// RolesGuard (API-06 + CR-02) — contrôle d'appartenance et rôle `viewer` pour les sessions dashboard.
//
// Logique :
//  1. Pas de session BA sur la requête (routes /api/v1/*, /portal/*, /api/public/*) → exempt, return true.
//     Ces routes sont protégées par ApiKeyGuard / ClientPortalGuard — pas par le rôle dashboard.
//  2. Lecture (GET, HEAD, OPTIONS) sans org active → return true (aucune donnée tenant atteignable :
//     forOrg refuse un orgId vide ; préserve les écrans avant création/choix d'org).
//  3. Écriture sans orgId ou userId → ForbiddenException (fail closed T-5-rbac-failopen).
//  4. Org active présente (toutes méthodes) sans userId → ForbiddenException.
//  5. Lookup rôle dans la table Better Auth `member` — les erreurs propagent (fail closed).
//     Pas de cache : une requête indexée par requête session, pour qu'un retrait soit effectif immédiatement.
//  6. role === null (non-membre, session résiduelle) → ForbiddenException, lecture ET écriture (CR-02).
//  7. role === 'viewer' sur une écriture → ForbiddenException 403 (T-5-viewer-escalation).
//  8. owner / member / admin sur n'importe quelle méthode ; viewer en lecture → return true.
@Injectable()
export class RolesGuard implements CanActivate {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean | undefined>(ROLES_GUARD_EXEMPT_KEY, [context.getHandler(), context.getClass()])) {
      return true;
    }
    const req = context.switchToHttp().getRequest<BetterAuthRequest>();

    // Règle 1 : routes sans session Better Auth (API-key / portail / public) — exempt.
    if (!req.session) {
      return true;
    }

    const method = (req.method ?? "GET").toUpperCase();
    const isWrite = WRITE_METHODS.has(method);
    const orgId = req.session?.session?.activeOrganizationId;
    const userId = req.session?.user?.id;

    // Règle 2 : lecture sans org active — rien de tenant à protéger.
    if (!isWrite && !orgId) {
      return true;
    }

    // Règles 3 + 4 : contexte incomplet — fail closed.
    if (!orgId || !userId) {
      throw new ForbiddenException();
    }

    // Règles 5 + 6 + 7 : appartenance et rôle — erreurs propagent (fail closed).
    const role = await getMemberRole(orgId, userId);
    if (role === null) {
      throw new ForbiddenException();
    }
    if (isWrite && role === "viewer") {
      throw new ForbiddenException();
    }

    // Règle 8 : autorisé.
    return true;
  }
}
