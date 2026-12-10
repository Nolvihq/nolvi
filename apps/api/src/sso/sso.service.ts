import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { auth, formatLoggedError, ssoRedirectUri } from "@nolvi/auth";
import pg from "pg";
import {
  SSO_ERROR_CODE,
  normalizeSsoDomains,
  ssoDomainVerificationIdentifier,
  ssoDomainVerificationRecordName,
  type CreateSsoProviderInput,
  type PublicSsoConfigDto,
  type SsoDomainVerificationDto,
  type SsoErrorCode,
  type SsoProviderDto,
  type SsoSettingsDto,
  type UpdateSsoProviderInput,
} from "@nolvi/shared";
import {
  SSO_ERROR_I18N_KEY,
  SSO_GENERIC_I18N_KEY,
  SSO_SCOPES,
  isAllowedSsoIssuer,
  mapSsoPluginError,
  mapSsoVerificationError,
  pluginErrorStatus,
  toSsoProviderDto,
  type SsoProviderRow,
} from "./sso-input";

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
  SSO_ERROR_CODE.DOMAIN_ALREADY_VERIFIED,
  SSO_ERROR_CODE.DOMAIN_VERIFICATION_EXPIRED,
]);

function ssoConflict(code: SsoErrorCode): ConflictException {
  return new ConflictException({ code, i18nKey: SSO_ERROR_I18N_KEY[code] });
}

// Erreur du plugin rendue sous son code stable : le texte du plugin n'atteint jamais le client.
function ssoRefusal(code: SsoErrorCode): ConflictException | BadRequestException {
  if (CONFLICT_CODES.has(code)) return ssoConflict(code);
  return new BadRequestException({ code, i18nKey: SSO_ERROR_I18N_KEY[code] });
}

// Erreur du plugin sans code connu (WR-05) : texte générique traduit, jamais celui du plugin. Une erreur 4xx du plugin
// est une entrée refusée (400), le reste une panne (500). Une erreur qui n'est pas du plugin repart telle quelle.
function genericPluginFailure(error: unknown): Error {
  const status = pluginErrorStatus(error);
  if (status === null) return error instanceof Error ? error : new Error("Erreur SSO inconnue");
  const body = { i18nKey: SSO_GENERIC_I18N_KEY };
  return status < 500 ? new BadRequestException(body) : new InternalServerErrorException(body);
}

// Même ensemble de domaines, à l'ordre et à la casse près (les deux listes sortent de normalizeSsoDomains ou du DTO).
function sameDomainSet(next: readonly string[], stored: readonly string[]): boolean {
  const storedSet = new Set(normalizeSsoDomains(stored) ?? []);
  return next.length === storedSet.size && next.every((domain) => storedSet.has(domain));
}


// Taille des pages de lecture des comptes et des lots de suppression des sessions.
const REVOCATION_PAGE_SIZE = 500;

function isPresent<T>(value: T | null | undefined): value is T {
  return value !== undefined && value !== null;
}

// Préfixe de la clé du verrou consultatif qui sérialise la création du fournisseur d'une org (IN-02).
const SSO_PROVIDER_LOCK_PREFIX = "sso-provider:";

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
    // D8 : un seul fournisseur par org. Vérification et enregistrement tiennent le même verrou par organisation : deux
    // créations simultanées ne passent plus toutes les deux la vérification (WR-06).
    await this.withOrgLock(orgId, async () => {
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
            // D10 : l'email de l'IdP n'est de confiance que si le propriétaire l'a demandé explicitement.
            trustIdpEmail: input.trustIdpEmail === true,
          },
        } as never);
      } catch (error) {
        const code = mapSsoPluginError(error);
        if (code !== null) throw ssoRefusal(code);
        // Ni le corps de la requête ni les en-têtes (secret, cookie) ne sont journalisés.
        this.logger.error(`Création du fournisseur SSO échouée (${formatLoggedError(error)})`);
        throw genericPluginFailure(error);
      }
    });
    const settings = await this.get(orgId);
    return settings.provider as SsoProviderDto;
  }

  // Verrou consultatif de transaction, par organisation, tenu sur une connexion dédiée pendant `work` (le plugin travaille
  // sur d'autres connexions) : `ssoProvider` est une table de Better Auth, sans contrainte d'unicité sur l'org que
  // Nolvi puisse ajouter par Prisma. Libéré au COMMIT ou au ROLLBACK, donc aussi si le processus tombe.
  private async withOrgLock(orgId: string, work: () => Promise<void>): Promise<void> {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    // Sans écouteur, une coupure de la connexion dédiée (redémarrage de Postgres) planterait le processus.
    client.on("error", (error: unknown) => {
      this.logger.error(`Connexion dédiée du verrou SSO en erreur (${formatLoggedError(error)})`);
    });
    await client.connect();
    try {
      await client.query("BEGIN");
      // Clé préfixée comme les autres verrous du dépôt (`org-export:`), pour ne jamais croiser un autre usage (IN-02).
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${SSO_PROVIDER_LOCK_PREFIX}${orgId}`]);
      await work();
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      await client.end().catch(() => undefined);
    }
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
    // D9 : le plugin remet la preuve à faux dès que la chaîne `domain` diffère, même pour un simple réordonnancement. Le
    // même ensemble de domaines n'est donc pas renvoyé : seul un domaine ajouté ou retiré demande une nouvelle preuve.
    if (domains !== null && !sameDomainSet(domains, current.domains)) body.domain = domains.join(",");
    if (isPresent(input.jitEnabled)) body.jitEnabled = input.jitEnabled;
    if (isPresent(input.jitRole)) body.jitRole = input.jitRole;
    if (isPresent(input.trustIdpEmail)) body.trustIdpEmail = input.trustIdpEmail;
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
      throw genericPluginFailure(error);
    }
    return (await this.get(orgId)).provider as SsoProviderDto;
  }

  // Jeton de preuve de domaine et noms des enregistrements TXT à publier (D9). Le plugin rend le jeton actif (idempotent)
  // ou en émet un nouveau après l'expiration de 7 jours. Limite du plugin : un jeton par fournisseur, donc la même valeur
  // sous chaque domaine listé. Le jeton est public par conception (il prouve le contrôle de la zone, il n'ouvre rien).
  async domainVerification(orgId: string, headers: Headers): Promise<SsoDomainVerificationDto> {
    const current = (await this.get(orgId)).provider;
    if (current === null) throw new NotFoundException({ i18nKey: "api.sso.not_found" });
    // Fournisseur déjà prouvé : rien à publier, refusé ici sans appeler le plugin (qui répondrait 409 DOMAIN_VERIFIED).
    if (current.domainVerified) throw ssoConflict(SSO_ERROR_CODE.DOMAIN_ALREADY_VERIFIED);
    let token: string;
    try {
      const result = (await auth.api.requestDomainVerification({
        headers,
        body: { providerId: current.providerId },
      } as never)) as unknown as { domainVerificationToken: string };
      token = result.domainVerificationToken;
    } catch (error) {
      throw this.domainVerificationFailure("Demande de preuve de domaine SSO échouée", error, current.domains);
    }
    const domains = normalizeSsoDomains(current.domains) ?? [];
    return {
      value: token,
      records: domains.map((domain) => ({ domain, name: ssoDomainVerificationRecordName(current.providerId, domain) })),
    };
  }

  // Vérifie les TXT de tous les domaines par le plugin (D9). Rend le fournisseur relu : la preuve est son état.
  async verifyDomains(orgId: string, headers: Headers): Promise<SsoProviderDto> {
    const current = (await this.get(orgId)).provider;
    if (current === null) throw new NotFoundException({ i18nKey: "api.sso.not_found" });
    try {
      await auth.api.verifyDomain({ headers, body: { providerId: current.providerId } } as never);
    } catch (error) {
      throw this.domainVerificationFailure("Vérification du domaine SSO échouée", error, current.domains);
    }
    return (await this.get(orgId)).provider as SsoProviderDto;
  }

  // Erreur du plugin de preuve de domaine (D9), lue sur son code : TXT absent ou différent (400, avec le domaine en échec
  // quand il est sûr), déjà prouvé ou jeton expiré (409). Le reste passe par le repli générique, jamais le texte du
  // plugin. Ni le corps de la requête ni les en-têtes (cookie) ne sont journalisés.
  private domainVerificationFailure(message: string, error: unknown, providerDomains: readonly string[]): Error {
    const failure = mapSsoVerificationError(error, providerDomains);
    if (failure !== null) {
      const body = { code: failure.code, ...(failure.domain === undefined ? {} : { domain: failure.domain }) };
      const i18nKey = SSO_ERROR_I18N_KEY[failure.code];
      return CONFLICT_CODES.has(failure.code)
        ? new ConflictException({ ...body, i18nKey })
        : new BadRequestException({ ...body, i18nKey });
    }
    this.logger.error(`${message} (${formatLoggedError(error)})`);
    return genericPluginFailure(error);
  }

  // Suppression du fournisseur de l'org (SSO-03). Le plugin retire le fournisseur et ses lignes `account`, mais ni les
  // sessions ni les adhésions. Ordre (M3) : les utilisateurs liés sont relevés d'abord (les lignes `account` sont leur
  // seul lien avec le fournisseur et disparaissent avec lui), le fournisseur est supprimé, puis leurs sessions sont
  // fermées : une connexion qui aboutit entre le relevé et la suppression est fermée aussi. Les sessions de l'appelant
  // sont gardées. Une suppression refusée par le plugin ne ferme rien. Le jeton de preuve DNS part juste après le
  // fournisseur, avant la fermeture des sessions, pour qu'un échec de celle-ci ne le laisse pas derrière (IN-04).
  async remove(orgId: string, headers: Headers, callerUserId: string): Promise<void> {
    const current = (await this.get(orgId)).provider;
    if (current === null) throw new NotFoundException({ i18nKey: "api.sso.not_found" });

    const linked = await this.linkedUserIds(current.providerId, callerUserId);
    try {
      await auth.api.deleteSSOProvider({ headers, body: { providerId: current.providerId } } as never);
    } catch (error) {
      const code = mapSsoPluginError(error);
      if (code !== null) throw ssoRefusal(code);
      this.logger.error(`Suppression du fournisseur SSO échouée (${formatLoggedError(error)})`);
      throw genericPluginFailure(error);
    }
    await this.removeVerificationToken(current.providerId);
    await this.revokeSessions(linked);
  }

  // IN-04 : le jeton de preuve DNS (ligne `verification` du plugin) part avec le fournisseur. Au mieux : le fournisseur est
  // déjà supprimé, un échec ici n'en fait pas une erreur 500 ; le jeton resté expire seul et ne prouve aucun fournisseur
  // recréé (la ligne la plus récente gagne).
  private async removeVerificationToken(providerId: string): Promise<void> {
    try {
      const { adapter } = await auth.$context;
      await adapter.deleteMany({
        model: "verification",
        where: [{ field: "identifier", value: ssoDomainVerificationIdentifier(providerId) }],
      });
    } catch (error) {
      this.logger.warn(`Jeton de preuve DNS du fournisseur SSO non supprimé (${formatLoggedError(error)})`);
    }
  }

  // Utilisateurs liés au fournisseur, sauf `keepUserId`. Les sessions ne portent pas leur origine : les sessions par mot
  // de passe d'un membre lié sont fermées avec les autres (copie de l'interface).
  private async linkedUserIds(providerId: string, keepUserId: string): Promise<string[]> {
    const { adapter } = await auth.$context;
    const userIds = new Set<string>();
    // `findMany` de Better Auth rend 100 lignes au plus par défaut : lecture par pages jusqu'à une page courte.
    for (let offset = 0; ; offset += REVOCATION_PAGE_SIZE) {
      const accounts = await adapter.findMany<{ userId: string }>({
        model: "account",
        where: [{ field: "providerId", value: providerId }],
        sortBy: { field: "id", direction: "asc" },
        limit: REVOCATION_PAGE_SIZE,
        offset,
      });
      for (const account of accounts) userIds.add(account.userId);
      if (accounts.length < REVOCATION_PAGE_SIZE) break;
    }
    userIds.delete(keepUserId);
    return [...userIds];
  }

  private async revokeSessions(userIds: readonly string[]): Promise<void> {
    const { adapter } = await auth.$context;
    for (let start = 0; start < userIds.length; start += REVOCATION_PAGE_SIZE) {
      await adapter.deleteMany({
        model: "session",
        where: [{ field: "userId", operator: "in", value: userIds.slice(start, start + REVOCATION_PAGE_SIZE) }],
      });
    }
  }

  // Au plus deux lignes lues : l'identifiant n'est montré que s'il ne peut pas désigner l'org d'un autre (D5). Seuls les
  // fournisseurs aux domaines prouvés comptent (D9, WR-02) : un fournisseur non prouvé refuse tout le monde, la page de
  // connexion ne propose donc pas un bouton qui finirait toujours en erreur.
  async publicConfig(): Promise<PublicSsoConfigDto> {
    const { adapter } = await auth.$context;
    const rows = await adapter.findMany<{ providerId: string }>({
      model: "ssoProvider",
      where: [{ field: "domainVerified", value: true }],
      limit: 2,
    });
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
