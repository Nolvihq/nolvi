import { jwt } from "better-auth/plugins";
import { oauthProvider } from "@better-auth/oauth-provider";
import { MCP_SCOPES } from "@kessel/shared";

// Serveur d'autorisation OAuth des connecteurs d'assistants (MCP-04, D-01) : @better-auth/oauth-provider 1.6.18
// et son enregistrement dynamique. Les URL publiées ici (émetteur, ressource) deviennent un contrat pour les
// connecteurs déjà enregistrés : ne plus les changer après livraison.
//
// Le plugin `mcp()` de better-auth est écarté (bâti sur `oidc-provider`, déprécié). Pas de CIMD ni de mise à
// niveau 1.7 dans cette phase ; ne pas copier les exemples de la doc en ligne (1.7.x).

const ACCESS_TOKEN_TTL_SECONDS = 3600;
const REFRESH_TOKEN_TTL_SECONDS = 2_592_000;
// A9 : Claude.ai sort d'adresses partagées, la limite par défaut du plugin (20/min) bloquerait des rafales de
// refresh d'instances distinctes. Appliquée seulement quand la limite de débit Better Auth est active (production).
const TOKEN_RATE_LIMIT = { window: 60, max: 120 } as const;

function baseUrl(env: NodeJS.ProcessEnv): string {
  return (env.BETTER_AUTH_URL ?? "").replace(/\/+$/, "");
}

/** URL de la ressource protégée = audience des jetons = champ `resource` du PRM (RFC 9728). */
export function mcpResourceUrl(env: NodeJS.ProcessEnv = process.env): string {
  return `${baseUrl(env)}/mcp`;
}

/** Émetteur du serveur d'autorisation (`iss` des jetons, RFC 8414) : la base de Better Auth. */
export function oauthIssuerUrl(env: NodeJS.ProcessEnv = process.env): string {
  return `${baseUrl(env)}/api/auth`;
}

// Une org par compte (D-10 phase 4) : le consentement est rattaché à l'org active de la session, jamais choisie
// par l'application (D-03). Sans org active on échoue fermé, le consentement ne se crée pas.
function consentReferenceId({ session }: { session: Record<string, unknown> }): string {
  const orgId = session.activeOrganizationId;
  if (typeof orgId !== "string" || orgId === "") throw new Error("Aucune organisation active");
  return orgId;
}

export function oauthPlugins() {
  return [
    // La route /token du plugin JWT est fermée (disabledPaths dans auth.ts) : seul /oauth2/token émet des jetons.
    jwt({ disableSettingJwtHeader: true }),
    oauthProvider({
      loginPage: "/login",
      consentPage: "/consent",
      // Pas d'« openid » : serveur OAuth pur (RFC 8414), pas OIDC.
      scopes: [...MCP_SCOPES],
      // `resource` doit valoir exactement l'URL /mcp : le jeton est alors un JWT d'audience /mcp, sinon opaque.
      validAudiences: [mcpResourceUrl()],
      // Pas de client_credentials : un jeton sans utilisateur n'a aucun usage sur /mcp.
      grantTypes: ["authorization_code", "refresh_token"],
      // Aucune gestion de clients par un compte connecté : /oauth2/create-client et /update-client contourneraient
      // l'allowlist de guardOAuthRegistration (redirect_uris libres). Seul l'enregistrement dynamique anonyme, borné,
      // crée des clients (T-05-19).
      clientPrivileges: async () => false,
      allowDynamicClientRegistration: true,
      // Claude et ChatGPT s'enregistrent sans compte ; la borne est guardOAuthRegistration (redirections, portées).
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultScopes: ["kessel:read", "offline_access"],
      clientRegistrationAllowedScopes: [...MCP_SCOPES],
      postLogin: {
        page: "/consent",
        shouldRedirect: async () => false,
        consentReferenceId,
      },
      customAccessTokenClaims: async ({ referenceId }) => ({ org_id: referenceId }),
      accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
      refreshTokenExpiresIn: REFRESH_TOKEN_TTL_SECONDS,
      rateLimit: { token: TOKEN_RATE_LIMIT },
      // Le .well-known du serveur d'autorisation est servi à la main par l'API Kessel (Nest, hors /api/auth).
      silenceWarnings: { oauthAuthServerConfig: true },
    }),
  ];
}
