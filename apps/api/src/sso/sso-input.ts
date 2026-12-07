import { DEFAULT_SSO_JIT_ROLE, isSsoJitRole, type SsoJitRole, type SsoProviderDto } from "@nolvi/shared";

// Aides pures du module SSO de l'API (plan 02.2-05) : rien ici n'importe @nolvi/auth, la spec unitaire tourne sans base.

/** Scopes demandés au fournisseur d'identité (D1) : jamais offline_access, aucun jeton de rafraîchissement. */
export const SSO_SCOPES = ["openid", "email", "profile"];

const LAST_FOUR = 4;

/** Ligne `ssoProvider` telle que l'adaptateur Better Auth la rend (oidcConfig est une chaîne JSON). */
export interface SsoProviderRow {
  providerId: string;
  issuer: string;
  domain: string;
  oidcConfig: string | { clientId?: unknown } | null;
  jitEnabled: boolean | null;
  jitRole: string | null;
}

// Fin de l'identifiant client seulement : le secret et le reste de la configuration ne sortent jamais (D6).
function clientIdLastFour(oidcConfig: SsoProviderRow["oidcConfig"]): string {
  let config: { clientId?: unknown } | null = null;
  if (typeof oidcConfig === "string") {
    try {
      config = JSON.parse(oidcConfig) as { clientId?: unknown };
    } catch {
      config = null;
    }
  } else {
    config = oidcConfig;
  }
  const clientId = typeof config?.clientId === "string" ? config.clientId : "";
  return clientId.slice(-LAST_FOUR);
}

/** Construit le DTO champ par champ : jamais `oidcConfig`, `clientSecret`, `userId` ni `samlConfig` (D6). */
export function toSsoProviderDto(row: SsoProviderRow, redirectURI: string): SsoProviderDto {
  const jitRole: SsoJitRole = isSsoJitRole(row.jitRole) ? row.jitRole : DEFAULT_SSO_JIT_ROLE;
  return {
    providerId: row.providerId,
    issuer: row.issuer,
    domains: row.domain
      .split(",")
      .map((domain) => domain.trim())
      .filter((domain) => domain !== ""),
    clientIdLastFour: clientIdLastFour(row.oidcConfig),
    jitEnabled: row.jitEnabled === true,
    jitRole,
    redirectURI,
  };
}
