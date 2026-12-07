import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { auth, formatLoggedError, ssoRedirectUri } from "@nolvi/auth";
import {
  SSO_ERROR_CODE,
  normalizeSsoDomains,
  type CreateSsoProviderInput,
  type PublicSsoConfigDto,
  type SsoErrorCode,
  type SsoProviderDto,
  type SsoSettingsDto,
  type UpdateSsoProviderInput,
} from "@nolvi/shared";
import { SSO_SCOPES, isAllowedSsoIssuer, mapSsoPluginError, toSsoProviderDto, type SsoProviderRow } from "./sso-input";

// Configuration du fournisseur SSO d'une org (SSO-01). Les écritures passent par `auth.api.registerSSOProvider`
// avec les en-têtes de l'appelant : le plugin revérifie que l'appelant est owner ou admin de l'org (seconde barrière
// après @OrgRoles). Les lectures passent par l'adaptateur Better Auth, sans appel à basePrisma (MODULES.md).
// Le secret client est stocké par le plugin et n'est jamais relu ni journalisé ici (D6).

// Codes qui sont un conflit d'état (409) ; les autres erreurs du plugin sont des entrées refusées (400).
const CONFLICT_CODES: ReadonlySet<SsoErrorCode> = new Set([
  SSO_ERROR_CODE.PROVIDER_ID_TAKEN,
  SSO_ERROR_CODE.PROVIDER_ID_RESERVED,
  SSO_ERROR_CODE.PROVIDER_EXISTS,
  SSO_ERROR_CODE.IDENTITY_LOCKED,
]);

function ssoConflict(code: SsoErrorCode): ConflictException {
  return new ConflictException({ code, i18nKey: `api.sso.${code}` });
}

// Erreur du plugin rendue sous son code stable : le texte du plugin n'atteint jamais le client.
function ssoRefusal(code: SsoErrorCode): ConflictException | BadRequestException {
  if (CONFLICT_CODES.has(code)) return ssoConflict(code);
  return new BadRequestException({ code, i18nKey: `api.sso.${code}` });
}

function isPresent<T>(value: T | null | undefined): value is T {
  return value !== undefined && value !== null;
}

@Injectable()
export class SsoService {
  private readonly logger = new Logger(SsoService.name);

  async get(orgId: string): Promise<SsoSettingsDto> {
    const { adapter } = await auth.$context;
    const row = await adapter.findOne<SsoProviderRow>({
      model: "ssoProvider",
      where: [{ field: "organizationId", value: orgId }],
    });
    return { provider: row ? toSsoProviderDto(row, ssoRedirectUri(row.providerId)) : null };
  }

  async create(orgId: string, headers: Headers, input: CreateSsoProviderInput): Promise<SsoProviderDto> {
    if (!isAllowedSsoIssuer(input.issuer)) {
      throw new BadRequestException({ i18nKey: "api.sso.invalid_issuer" });
    }
    const domains = normalizeSsoDomains(input.domains);
    if (domains === null) {
      throw new BadRequestException({ i18nKey: "api.sso.invalid_domains" });
    }
    // D8 : un seul fournisseur par org, refusé avant tout appel réseau du plugin.
    if ((await this.get(orgId)).provider !== null) throw ssoConflict(SSO_ERROR_CODE.PROVIDER_EXISTS);
    if (await this.providerIdExists(input.providerId)) throw ssoConflict(SSO_ERROR_CODE.PROVIDER_ID_TAKEN);

    try {
      // L'émetteur est transmis tel quel : le plugin le compare octet pour octet au document de découverte.
      await auth.api.registerSSOProvider({
        headers,
        body: {
          providerId: input.providerId,
          issuer: input.issuer,
          domain: domains.join(","),
          organizationId: orgId,
          // D1 : PKCE forcé et scopes fixes, jamais ceux du corps.
          oidcConfig: { clientId: input.clientId, clientSecret: input.clientSecret, pkce: true, scopes: SSO_SCOPES },
          jitEnabled: input.jitEnabled,
          jitRole: input.jitRole,
        },
      } as never);
    } catch (error) {
      const code = mapSsoPluginError(error);
      if (code !== null) throw ssoRefusal(code);
      // Ni le corps de la requête ni les en-têtes (secret, cookie) ne sont journalisés.
      this.logger.error(`Création du fournisseur SSO échouée (${formatLoggedError(error)})`);
      throw error;
    }
    const settings = await this.get(orgId);
    return settings.provider as SsoProviderDto;
  }

  // Modification partielle : un champ absent garde sa valeur stockée, un corps vide n'appelle pas le plugin.
  // Le fournisseur est celui de l'org de la session, jamais un identifiant du corps (D8) ; l'émetteur et l'identifiant ne
  // sont pas modifiables (D5, absents du DTO).
  async update(orgId: string, headers: Headers, input: UpdateSsoProviderInput): Promise<SsoProviderDto> {
    const current = (await this.get(orgId)).provider;
    if (current === null) throw new NotFoundException({ i18nKey: "api.sso.not_found" });

    const domains = input.domains === undefined || input.domains === null ? null : normalizeSsoDomains(input.domains);
    if (input.domains !== undefined && input.domains !== null && domains === null) {
      throw new BadRequestException({ i18nKey: "api.sso.invalid_domains" });
    }
    const touchesCredentials = isPresent(input.clientId) || isPresent(input.clientSecret);
    const body: Record<string, unknown> = { providerId: current.providerId };
    if (domains !== null) body.domain = domains.join(",");
    if (isPresent(input.jitEnabled)) body.jitEnabled = input.jitEnabled;
    if (isPresent(input.jitRole)) body.jitRole = input.jitRole;
    if (touchesCredentials) {
      // D1 : PKCE et scopes renvoyés à chaque modification des identifiants ; le plugin fusionne sur la configuration
      // stockée, donc un clientId ou un secret omis reste en place.
      body.oidcConfig = {
        ...(isPresent(input.clientId) ? { clientId: input.clientId } : {}),
        ...(isPresent(input.clientSecret) ? { clientSecret: input.clientSecret } : {}),
        pkce: true,
        scopes: SSO_SCOPES,
      };
    }
    // Seul l'identifiant est présent : rien à modifier, le plugin refuserait le corps vide.
    if (Object.keys(body).length === 1) return current;

    try {
      await auth.api.updateSSOProvider({ headers, body } as never);
    } catch (error) {
      const code = mapSsoPluginError(error);
      if (code !== null) throw ssoRefusal(code);
      // Ni le corps de la requête ni les en-têtes (secret, cookie) ne sont journalisés.
      this.logger.error(`Modification du fournisseur SSO échouée (${formatLoggedError(error)})`);
      throw error;
    }
    return (await this.get(orgId)).provider as SsoProviderDto;
  }

  // Au plus deux lignes lues : l'identifiant n'est montré que s'il ne peut pas désigner l'org d'un autre (D5).
  async publicConfig(): Promise<PublicSsoConfigDto> {
    const { adapter } = await auth.$context;
    const rows = await adapter.findMany<{ providerId: string }>({ model: "ssoProvider", limit: 2 });
    if (rows.length === 0) return { available: false };
    if (rows.length === 1) return { available: true, providerId: rows[0].providerId };
    return { available: true };
  }

  private async providerIdExists(providerId: string): Promise<boolean> {
    const { adapter } = await auth.$context;
    const row = await adapter.findOne<{ id: string }>({
      model: "ssoProvider",
      where: [{ field: "providerId", value: providerId }],
    });
    return row !== null;
  }
}
