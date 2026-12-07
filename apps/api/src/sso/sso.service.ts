import { Injectable } from "@nestjs/common";
import { auth, ssoRedirectUri } from "@nolvi/auth";
import { normalizeSsoDomains, type CreateSsoProviderInput, type SsoProviderDto, type SsoSettingsDto } from "@nolvi/shared";
import { SSO_SCOPES, toSsoProviderDto, type SsoProviderRow } from "./sso-input";

// Configuration du fournisseur SSO d'une org (SSO-01). Les écritures passent par `auth.api.registerSSOProvider`
// avec les en-têtes de l'appelant : le plugin revérifie que l'appelant est owner ou admin de l'org (seconde barrière
// après @OrgRoles). Les lectures passent par l'adaptateur Better Auth, sans appel à basePrisma (MODULES.md).
// Le secret client est stocké par le plugin et n'est jamais relu ici (D6).

@Injectable()
export class SsoService {
  async get(orgId: string): Promise<SsoSettingsDto> {
    const { adapter } = await auth.$context;
    const row = await adapter.findOne<SsoProviderRow>({
      model: "ssoProvider",
      where: [{ field: "organizationId", value: orgId }],
    });
    return { provider: row ? toSsoProviderDto(row, ssoRedirectUri(row.providerId)) : null };
  }

  async create(orgId: string, headers: Headers, input: CreateSsoProviderInput): Promise<SsoProviderDto> {
    // L'émetteur est transmis tel quel : le plugin le compare octet pour octet au document de découverte.
    await auth.api.registerSSOProvider({
      headers,
      body: {
        providerId: input.providerId,
        issuer: input.issuer,
        domain: (normalizeSsoDomains(input.domains) ?? input.domains).join(","),
        organizationId: orgId,
        // D1 : PKCE forcé et scopes fixes, jamais ceux du corps.
        oidcConfig: { clientId: input.clientId, clientSecret: input.clientSecret, pkce: true, scopes: SSO_SCOPES },
        jitEnabled: input.jitEnabled,
        jitRole: input.jitRole,
      },
    } as never);
    const settings = await this.get(orgId);
    return settings.provider as SsoProviderDto;
  }
}
