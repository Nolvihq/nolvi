import { ExecutionContext, Injectable } from "@nestjs/common";
import { ThrottlerGuard, type ThrottlerRequest } from "@nestjs/throttler";

// Clé posée par @AllowAnonymous() de @thallesp/nestjs-better-auth : routes publiques, portail, clés d'API.
const PUBLIC_ROUTE_KEY = "PUBLIC";
const DEFAULT_DASHBOARD_LIMIT_PER_MIN = 600;
const WINDOW_MS = 60_000;

// DashboardThrottlerGuard : limite de débit des routes à session (dashboard), un compteur par utilisateur, toutes
// routes confondues. Les routes publiques, le portail, /api/v1 et le MCP sont @AllowAnonymous et gardent leur
// limite propre ; une requête sans session n'est pas comptée ici. La limite est large : elle arrête un compte
// qui sature la machine (PDF, IA), pas un usage normal. Réglable par DASHBOARD_RATE_LIMIT_PER_MIN.
// Doit s'exécuter APRÈS l'AuthGuard de Better Auth, qui attache la session (même ordre que TermsGuard).
@Injectable()
export class DashboardThrottlerGuard extends ThrottlerGuard {
  protected override async shouldSkip(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, targets)) return true;
    const { req } = this.getRequestResponse(context);
    return userIdOf(req) === null;
  }

  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    return `user:${userIdOf(req) ?? String(req["ip"])}`;
  }

  // Une seule clé par utilisateur : la clé par défaut contient aussi la route, ce qui donnerait un compteur par route.
  protected override generateKey(_context: ExecutionContext, suffix: string, name: string): string {
    return `dashboard-${name}-${suffix}`;
  }

  protected override handleRequest(requestProps: ThrottlerRequest): Promise<boolean> {
    return super.handleRequest({ ...requestProps, limit: dashboardLimit(), ttl: WINDOW_MS });
  }
}

function dashboardLimit(): number {
  const configured = Number(process.env.DASHBOARD_RATE_LIMIT_PER_MIN);
  return Number.isInteger(configured) && configured >= 1 ? configured : DEFAULT_DASHBOARD_LIMIT_PER_MIN;
}

function userIdOf(req: Record<string, unknown>): string | null {
  const session = req["session"] as { user?: { id?: unknown } } | null | undefined;
  const id = session?.user?.id;
  return typeof id === "string" && id !== "" ? id : null;
}
