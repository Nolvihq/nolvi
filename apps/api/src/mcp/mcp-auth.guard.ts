import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";
import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, Logger, UnauthorizedException } from "@nestjs/common";
import { I18nService } from "nestjs-i18n";
import { verifyJwsAccessToken } from "better-auth/oauth2";
import { auth, mcpResourceUrl, oauthIssuerUrl } from "@kessel/auth";
import { basePrisma, forOrg } from "@kessel/db";
import { MCP_WRITE_SCOPE } from "@kessel/shared";
import { getMemberRole } from "../rbac/member-role";
import { toApiLocale, type ApiLocale } from "../i18n/locale";
import type { McpPrincipal, McpRole, RequestWithMcp } from "./mcp-principal";

// McpAuthGuard — authentifie /mcp (D-01). Seule l'authentification Bearer ouvre le MCP : le cookie de session web
// est ignoré (pas de CSRF possible, T-05-14). Deux voies, un principal : clé API `ksl_live_` ou JWT OAuth (plan 06).
//
// Sécurité :
//  - 401 UNIFORME (même corps, même en-tête) pour toute identification qui échoue : absente, mal formée,
//    inconnue, révoquée (anti-énumération).
//  - Lookup par hash unique (basePrisma : keyHash est @unique sans orgId, l'org est ce qu'on cherche).
//  - Interrupteur MCP de l'org et rôle relus en base à chaque requête (pas de cache) : un membre retiré
//    perd l'accès à l'appel suivant.
//  - Jeton et hash ne sont jamais journalisés.
//  - JWT : vérifié en process (JWKS de Better Auth), émetteur fixé et audience = URL exacte de /mcp (T-05-20) ; un
//    jeton opaque, expiré, d'une autre audience ou d'un autre émetteur échoue comme une clé inconnue. À chaque
//    appel, une McpConnection ET un consentement vivants sont exigés (T-05-22) ; le rôle n'est jamais lu dans le
//    jeton (T-05-21).

const BEARER_PREFIX = "Bearer ";
const KEY_PREFIX = "Bearer ksl_live_";

// D-05 : message exact affiché à l'utilisateur de l'assistant quand le propriétaire a coupé le MCP. Référence française
// (specs) : le texte envoyé vient de mcp.errors.disabled, dans la langue de l'organisation.
export const MCP_DISABLED_MESSAGE =
  "Les connexions d'assistants sont désactivées pour cette organisation. Demandez au propriétaire de les réactiver dans Kessel, page Assistants connectés."; // i18n-ignore: refus de transport avant tout principal, texte exact vérifié (D-05)
const MCP_REFUSAL_JSON_RPC_CODE = -32001;
const MCP_FORBIDDEN_MESSAGE = "Accès refusé."; // i18n-ignore: refus de transport avant tout principal

// verifyAccessToken (better-auth/oauth2) 1.6.18 n'accepte qu'une URL de JWKS (appel HTTP vers soi-même) : on utilise
// verifyJwsAccessToken, même vérification avec un JWKS lu en process. Un seul objet stable :
// verifyJwsAccessToken met le JWKS en cache sous cette clé (TTL du SDK, rafraîchi sur kid inconnu).
const JWKS_CACHE_KEY = {};

type ApiKeyRow = NonNullable<Awaited<ReturnType<typeof basePrisma.apiKey.findUnique>>>;

// Appelant authentifié, avant les contrôles d'org (interrupteur, rôle) communs aux deux voies.
interface Authenticated {
  orgId: string;
  toPrincipal: () => Promise<Omit<McpPrincipal, "locale"> | null>;
}

interface JwtClaims {
  userId: string;
  clientId: string;
  orgId: string;
  scopes: string[];
}

function jsonRpcRefusal(message: string) {
  return { jsonrpc: "2.0", error: { code: MCP_REFUSAL_JSON_RPC_CODE, message }, id: null };
}

function resourceMetadataUrl(): string {
  const base = (process.env.BETTER_AUTH_URL ?? "").replace(/\/+$/, "");
  return `${base}/.well-known/oauth-protected-resource/mcp`;
}

function asRole(value: string): McpRole {
  return value === "owner" || value === "viewer" ? value : "member";
}

@Injectable()
export class McpAuthGuard implements CanActivate {
  private readonly logger = new Logger("McpAuth");

  // @Inject explicite : le token DI ne dépend pas de design:paramtypes (build esbuild + SWC).
  constructor(@Inject(I18nService) private readonly i18n: I18nService) {}

  // Refus de transport dans la langue de l'organisation (D-24) ; clé absente : le français de référence.
  private refusal(key: "disabled" | "forbidden", lang: ApiLocale, fallback: string) {
    const text = this.i18n.translate(`mcp.errors.${key}`, { lang });
    return jsonRpcRefusal(typeof text === "string" && text !== `mcp.errors.${key}` ? text : fallback);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<RequestWithMcp>();
    const res = http.getResponse<ServerResponse>();

    const authenticated = await this.authenticate(req.headers.authorization);
    if (!authenticated) {
      // L'en-tête est posé avant de lever : le filtre d'exceptions ne le retire pas.
      res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${resourceMetadataUrl()}"`);
      throw new UnauthorizedException();
    }

    // D-05 : interrupteur lu en base à chaque appel, avant le rôle.
    const org = await basePrisma.organization.findUnique({ where: { id: authenticated.orgId }, select: { mcpEnabled: true, defaultLocale: true } });
    if (!org?.mcpEnabled) throw new ForbiddenException(this.refusal("disabled", toApiLocale(org?.defaultLocale), MCP_DISABLED_MESSAGE));

    const identity = await authenticated.toPrincipal();
    // Appelant valide mais qui n'est plus membre de l'org : accès refusé (T-05-16).
    if (!identity) throw new ForbiddenException(this.refusal("forbidden", toApiLocale(org.defaultLocale), MCP_FORBIDDEN_MESSAGE));
    // Langue de l'organisation, relue avec l'interrupteur à chaque appel : seuls fr et en en sortent (D-24).
    const principal: McpPrincipal = { ...identity, locale: toApiLocale(org.defaultLocale) };

    // D-04 : dernière utilisation affichée dans « Assistants connectés ». updateMany : une révocation concurrente
    // qui a supprimé la ligne entre-temps ne doit pas faire échouer l'appel en 500.
    if (principal.kind === "oauth" && principal.connectionId) {
      await forOrg(principal.orgId).mcpConnection.updateMany({
        where: { id: principal.connectionId },
        data: { lastUsedAt: new Date() },
      });
    }

    req.mcpPrincipal = principal;
    return true;
  }

  private async authenticate(authorization: string | undefined): Promise<Authenticated | null> {
    if (authorization?.startsWith(KEY_PREFIX)) {
      const apiKey = await this.findApiKey(authorization);
      return apiKey ? { orgId: apiKey.orgId, toPrincipal: () => this.apiKeyPrincipal(apiKey) } : null;
    }
    if (authorization?.startsWith(BEARER_PREFIX)) return this.authenticateJwt(authorization.slice(BEARER_PREFIX.length));
    return null;
  }

  private async findApiKey(authorization: string): Promise<ApiKeyRow | null> {
    const keyHash = createHash("sha256").update(authorization.slice(BEARER_PREFIX.length)).digest("hex");
    const apiKey = await basePrisma.apiKey.findUnique({ where: { keyHash } });
    return apiKey && apiKey.revokedAt === null ? apiKey : null;
  }

  private async apiKeyPrincipal(apiKey: ApiKeyRow): Promise<Omit<McpPrincipal, "locale"> | null> {
    const base = {
      kind: "api_key",
      orgId: apiKey.orgId,
      apiKeyId: apiKey.id,
      connectionId: null,
      clientId: null,
    } as const;

    // Clé sans utilisateur rattaché (clé historique, U-09) : lecture seule.
    if (apiKey.userId === null) return { ...base, userId: null, role: "viewer", readOnly: true };

    const role = await getMemberRole(apiKey.orgId, apiKey.userId);
    if (role === null) return null;
    return { ...base, userId: apiKey.userId, role: asRole(role), readOnly: false };
  }

  // Jeton d'accès OAuth : signature, émetteur, audience et expiration vérifiés en process.
  private async authenticateJwt(token: string): Promise<Authenticated | null> {
    const claims = await this.verifyJwt(token);
    if (!claims) return null;
    const { userId, clientId, orgId, scopes } = claims;

    // Le jeton ne vaut que tant que la connexion ET le consentement existent (révocation immédiate, T-05-22).
    const connection = await basePrisma.mcpConnection.findUnique({
      where: { orgId_userId_clientId: { orgId, userId, clientId } },
    });
    if (!connection) return null;
    const { adapter } = await auth.$context;
    const consent = await adapter.findOne<{ scopes?: string[] }>({
      model: "oauthConsent",
      where: [
        { field: "clientId", value: clientId },
        { field: "userId", value: userId },
        { field: "referenceId", value: orgId },
      ],
    });
    if (!consent) return null;

    return {
      orgId,
      toPrincipal: async () => {
        // Rôle relu en base à chaque appel, jamais lu dans le jeton (T-05-21).
        const role = await getMemberRole(orgId, userId);
        if (role === null) return null;
        const effectiveRole = asRole(role);
        // D-02 : lecture seule si la connexion l'est, si le jeton ou le consentement n'ont pas la portée d'écriture,
        // ou si le rôle est lecteur.
        const readOnly =
          connection.readOnly ||
          !scopes.includes(MCP_WRITE_SCOPE) ||
          !(consent.scopes ?? []).includes(MCP_WRITE_SCOPE) ||
          effectiveRole === "viewer";
        return {
          kind: "oauth",
          orgId,
          userId,
          role: effectiveRole,
          readOnly,
          apiKeyId: null,
          connectionId: connection.id,
          clientId,
        };
      },
    };
  }

  private async verifyJwt(token: string): Promise<JwtClaims | null> {
    try {
      const payload = await verifyJwsAccessToken(token, {
        jwksFetch: () => auth.api.getJwks(),
        jwksCacheKey: JWKS_CACHE_KEY,
        verifyOptions: { issuer: oauthIssuerUrl(), audience: mcpResourceUrl() },
      });
      const { sub, azp, org_id: orgId, scope } = payload as Record<string, unknown>;
      if (typeof sub !== "string" || typeof azp !== "string" || typeof orgId !== "string" || orgId === "") return null;
      return { userId: sub, clientId: azp, orgId, scopes: typeof scope === "string" ? scope.split(" ") : [] };
    } catch (error) {
      // Jeton opaque, expiré, d'une autre audience ou d'un autre émetteur : même 401. Nom seul journalisé, jamais le jeton.
      this.logger.debug(`Jeton refusé : ${error instanceof Error ? error.name : "inconnu"}`);
      return null;
    }
  }
}
