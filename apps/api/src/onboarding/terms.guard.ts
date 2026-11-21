import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ACCOUNT_ERROR_CODE } from "@kessel/shared";
import { AccessService } from "./access.service";

// TermsGuard (RGPD-03, option b) : une route à session utilisateur répond 403 TERMS_PENDING tant que
// l'utilisateur n'a pas accepté la version courante de chaque texte. Échec fermé : si l'état ne peut pas être
// calculé, la requête échoue (500), elle n'est jamais laissée passer ; sans session sur une route non exemptée : 401.

const ALLOW_PENDING_TERMS_KEY = "kessel:allow-pending-terms";
// Clé posée par @AllowAnonymous() de @thallesp/nestjs-better-auth : routes publiques, portail, clés d'API.
const PUBLIC_ROUTE_KEY = "PUBLIC";

/** Exempte une route (ou un contrôleur) du blocage : la route reste accessible avec des CGU en attente. */
export const AllowPendingTerms = (): MethodDecorator & ClassDecorator => SetMetadata(ALLOW_PENDING_TERMS_KEY, true);

// Familles de routes sans session utilisateur ou gérées hors du guard : Better Auth (dont la déconnexion),
// textes légaux et config publics, portail client, webhooks entrants, clés d'API, santé. Un cookie de session
// présent sur ces routes (navigateur du même utilisateur) ne les rend pas bloquantes.
const EXEMPT_PATH_PREFIXES = ["/api/auth", "/api/public", "/api/v1", "/api/webhooks", "/portal", "/health"];

interface TermsRequest {
  session?: { user?: { id?: string } } | null;
  path?: string;
  url?: string;
}

function isExemptPath(path: string): boolean {
  return EXEMPT_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

@Injectable()
export class TermsGuard implements CanActivate {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING_TERMS_KEY, targets)) return true;
    // L'AuthGuard attache la session AVANT de lire @AllowAnonymous : une route publique peut donc porter une session.
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, targets)) return true;

    const req = context.switchToHttp().getRequest<TermsRequest>();
    const userId = req.session?.user?.id;
    // Échec fermé : toute route non exemptée exige une session. Les routes sans session (clé d'API, portail,
    // public) portent @AllowAnonymous et sont sorties plus haut ; si l'ordre des guards change et que ce guard
    // passe avant l'AuthGuard, la requête est refusée au lieu de passer.
    if (!userId) throw new UnauthorizedException();
    if (isExemptPath(req.path ?? req.url ?? "")) return true;

    const pending = await this.access.getPendingTerms(userId);
    if (pending.length > 0) {
      throw new ForbiddenException({
        code: ACCOUNT_ERROR_CODE.TERMS_PENDING,
        message: "Acceptez la version en vigueur des conditions d'utilisation pour continuer.",
      });
    }
    return true;
  }
}
