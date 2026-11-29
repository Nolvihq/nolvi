import { Controller, Get, Header } from "@nestjs/common";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { auth, mcpResourceUrl, oauthIssuerUrl } from "@kessel/auth";
import { MCP_SCOPES } from "@kessel/shared";

// Métadonnées de découverte OAuth (MCP-04, D-01). Servies par Nest, hors /api/auth : les clients les cherchent à la
// racine du site (Caddy et le proxy Vite les routent ici, jamais vers la SPA, qui répondrait 200 HTML).
// Publiques par nature (RFC 9728 et RFC 8414) : aucune donnée d'org ni de compte.
const DISCOVERY_CACHE_CONTROL = "public, max-age=15, stale-while-revalidate=15, stale-if-error=86400";

@Controller(".well-known")
@AllowAnonymous()
export class WellKnownController {
  // RFC 9728. `resource` doit être égal à l'URL saisie dans le connecteur, chemin compris.
  @Get(["oauth-protected-resource", "oauth-protected-resource/mcp"])
  @Header("Cache-Control", DISCOVERY_CACHE_CONTROL)
  protectedResource() {
    return {
      resource: mcpResourceUrl(),
      authorization_servers: [oauthIssuerUrl()],
      scopes_supported: [...MCP_SCOPES],
      bearer_methods_supported: ["header"],
    };
  }

  // RFC 8414, avec le chemin de l'émetteur (/api/auth) en suffixe.
  @Get("oauth-authorization-server/api/auth")
  @Header("Cache-Control", DISCOVERY_CACHE_CONTROL)
  authorizationServer() {
    return auth.api.getOAuthServerConfig();
  }
}
