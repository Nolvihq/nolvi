import { BadRequestException, ForbiddenException, Injectable, Logger } from "@nestjs/common";
import { auth, oauthIssuerUrl } from "@nolvi/auth";
import { basePrisma } from "@nolvi/db";
import {
  MCP_ERROR_CODE,
  MCP_WRITE_SCOPE,
  sanitizeUntrustedText,
  type McpConsentContextDto,
  type McpConsentDecision,
  type McpConsentResult,
  type McpErrorCode,
} from "@nolvi/shared";
import { getMemberRole } from "../rbac/member-role";
import { toMcpRole, type McpRole } from "./mcp-principal";

// Consentement d'un connecteur d'assistant (MCP-04, D-02, D-03, D-05). Chemin UNIQUE de création d'une
// McpConnection : la page web /consent appelle ce service, qui transmet la décision au plugin OAuth.
//
// Le web n'est cru que pour `accept` et `readOnly`. L'org est celle de la session (jamais celle de l'application),
// le rôle est relu en base, la portée demandée vient de la requête signée par le plugin, pas du corps du web.

const CLIENT_NAME_MAX_CHARS = 60;

export interface ConsentSession {
  user: { id: string };
  session: { activeOrganizationId?: string | null };
}

interface OAuthClientRow {
  name?: string | null;
  redirectUris?: string[] | null;
}

interface ParsedQuery {
  clientId: string;
  redirectUri: string;
  scopes: string[];
}

type ConsentDecisionInput = McpConsentDecision & { query: string };

function refusal(Exception: typeof BadRequestException | typeof ForbiddenException, code: McpErrorCode) {
  return new Exception({ code });
}

// Erreur 4xx du plugin (better-call a plusieurs classes APIError selon le paquet : on lit le code, pas la classe).
function isClientError(error: unknown): boolean {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === "number" && status >= 400 && status < 500;
}

// Consentement OAuth d'une personne pour un client dans une organisation (référence = orgId) ; null s'il n'existe pas.
export async function findOauthConsent(userId: string, clientId: string, orgId: string) {
  const { adapter } = await auth.$context;
  return adapter.findOne<{ scopes?: string[] }>({
    model: "oauthConsent",
    where: [
      { field: "clientId", value: clientId },
      { field: "userId", value: userId },
      { field: "referenceId", value: orgId },
    ],
  });
}

@Injectable()
export class McpConsentService {
  private readonly logger = new Logger(McpConsentService.name);

  /** Ce que l'application demande, au nom de qui : affiché par la page /consent avant toute décision. */
  async context(session: ConsentSession, rawQuery: string): Promise<McpConsentContextDto> {
    const { orgId, role } = await this.resolveMembership(session);
    const query = this.parseQuery(rawQuery);
    const client = await this.findClient(query);
    const org = await basePrisma.organization.findUnique({ where: { id: orgId }, select: { name: true, mcpEnabled: true } });
    if (!org) throw refusal(ForbiddenException, MCP_ERROR_CODE.NO_ORGANIZATION);

    // Ni logo_uri ni client_uri : rien de fourni par l'application n'est chargé ni affiché comme lien (T-05-19).
    return {
      clientName: this.clientName(client),
      redirectUri: query.redirectUri,
      orgName: org.name,
      role,
      requestedWrite: query.scopes.includes(MCP_WRITE_SCOPE),
      mcpEnabled: org.mcpEnabled,
    };
  }

  async decide(session: ConsentSession, headers: Headers, decision: ConsentDecisionInput): Promise<McpConsentResult> {
    const { orgId, role } = await this.resolveMembership(session);
    const query = this.parseQuery(decision.query);
    const client = await this.findClient(query);

    if (decision.accept) {
      const org = await basePrisma.organization.findUnique({ where: { id: orgId }, select: { mcpEnabled: true } });
      if (!org?.mcpEnabled) throw refusal(ForbiddenException, MCP_ERROR_CODE.MCP_DISABLED);
    }

    // D-02, T-05-21 : « Lecture seule » si l'utilisateur le veut, s'il est lecteur, ou si l'application n'a rien
    // demandé en écriture. La portée accordée est réduite en conséquence : une demande d'écriture ultérieure ne
    // trouve pas de consentement qui la couvre et réaffiche l'écran (A7).
    const readOnlyRequested = decision.readOnly || role === "viewer" || !query.scopes.includes(MCP_WRITE_SCOPE);
    const scope = readOnlyRequested ? query.scopes.filter((s) => s !== MCP_WRITE_SCOPE).join(" ") : undefined;

    const redirectTo = await this.forwardToPlugin(headers, decision, scope);
    if (decision.accept) {
      // Le plugin a vérifié la signature de la requête : à partir d'ici clientId et org sont sûrs. La vérité sur
      // la portée est celle que le plugin vient d'enregistrer.
      try {
        const granted = await this.grantedScopes(session.user.id, query.clientId, orgId);
        const readOnly = readOnlyRequested || !granted.includes(MCP_WRITE_SCOPE);
        const clientName = this.clientName(client);
        await basePrisma.mcpConnection.upsert({
          where: { orgId_userId_clientId: { orgId, userId: session.user.id, clientId: query.clientId } },
          create: { orgId, userId: session.user.id, clientId: query.clientId, clientName, readOnly },
          update: { clientName, readOnly },
        });
      } catch (error) {
        // Le plugin a déjà enregistré le consentement : sans connexion, le prochain authorize sauterait l'écran de
        // consentement et délivrerait un jeton que le guard refuse en 401 à chaque appel, sans ligne à révoquer.
        // On retire donc ce consentement pour que l'écran réapparaisse, puis on remonte l'erreur d'origine.
        await this.discardConsent(session.user.id, query.clientId, orgId);
        throw error;
      }
    }
    return { redirectTo };
  }

  private async discardConsent(userId: string, clientId: string, orgId: string): Promise<void> {
    try {
      await basePrisma.$executeRaw`DELETE FROM "oauthConsent" WHERE "userId" = ${userId} AND "clientId" = ${clientId} AND "referenceId" = ${orgId}`;
    } catch (cleanupError) {
      this.logger.error(`Consentement orphelin non retiré après un échec de connexion MCP : ${String(cleanupError)}`);
    }
  }

  private async resolveMembership(session: ConsentSession): Promise<{ orgId: string; role: McpRole }> {
    const orgId = session.session.activeOrganizationId;
    if (!orgId) throw refusal(ForbiddenException, MCP_ERROR_CODE.NO_ORGANIZATION);
    const role = await getMemberRole(orgId, session.user.id);
    if (role === null) throw refusal(ForbiddenException, MCP_ERROR_CODE.NO_ORGANIZATION);
    return { orgId, role: toMcpRole(role) };
  }

  private parseQuery(rawQuery: string): ParsedQuery {
    const params = new URLSearchParams(rawQuery);
    const clientId = params.get("client_id");
    const redirectUri = params.get("redirect_uri");
    if (!clientId || !redirectUri) throw refusal(BadRequestException, MCP_ERROR_CODE.CONSENT_INVALID);
    const scopes = (params.get("scope") ?? "").split(" ").filter(Boolean);
    return { clientId, redirectUri, scopes };
  }

  // Client inconnu ou redirect_uri non enregistrée : requête altérée (la signature fait foi à la décision).
  private async findClient(query: ParsedQuery): Promise<OAuthClientRow> {
    const { adapter } = await auth.$context;
    const client = await adapter.findOne<OAuthClientRow>({
      model: "oauthClient",
      where: [{ field: "clientId", value: query.clientId }],
    });
    if (!client || !client.redirectUris?.includes(query.redirectUri)) {
      throw refusal(BadRequestException, MCP_ERROR_CODE.CONSENT_INVALID);
    }
    return client;
  }

  // Nom déclaré par l'application, jamais vérifié : assaini et borné avant tout affichage ou stockage. Une application
  // sans nom lisible garde le nom vide : le web (displayClientName) affiche alors le libellé de repli dans la langue de
  // l'utilisateur, au lieu d'un texte français enregistré en base.
  private clientName(client: OAuthClientRow): string {
    return sanitizeUntrustedText(client.name ?? "", CLIENT_NAME_MAX_CHARS).text.trim();
  }

  private async forwardToPlugin(headers: Headers, decision: ConsentDecisionInput, scope: string | undefined): Promise<string> {
    try {
      const result: unknown = await auth.api.oauth2Consent({
        headers,
        // Le plugin exige une requête (le sous-flux d'autorisation lit ses en-têtes) : on lui rend celle de la personne.
        request: new Request(`${oauthIssuerUrl()}/oauth2/consent`, { method: "POST", headers }),
        body: { accept: decision.accept, oauth_query: decision.query, ...(decision.accept && scope !== undefined ? { scope } : {}) },
      });
      // Avec une requête, better-auth rend une Response : on en lit le corps JSON { redirect, url }.
      const payload: unknown = result instanceof Response ? await result.json() : result;
      const url = (payload as { url?: unknown } | null)?.url;
      if (typeof url !== "string") throw refusal(BadRequestException, MCP_ERROR_CODE.CONSENT_INVALID);
      return url;
    } catch (error) {
      // Signature invalide ou expirée, portée non demandée : corps sans détail interne.
      if (isClientError(error)) throw refusal(BadRequestException, MCP_ERROR_CODE.CONSENT_INVALID);
      throw error;
    }
  }

  private async grantedScopes(userId: string, clientId: string, orgId: string): Promise<string[]> {
    return (await findOauthConsent(userId, clientId, orgId))?.scopes ?? [];
  }
}
