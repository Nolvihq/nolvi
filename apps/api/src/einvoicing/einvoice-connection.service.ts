import {
  BadGatewayException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
  type HttpException,
} from "@nestjs/common";
import { describeError } from "@kessel/auth";
import { basePrisma, forOrg, type Prisma } from "@kessel/db";
import { PA_PORT, type PaConnectionTestResult, type PaCredentials, type PaPort } from "@kessel/einvoicing";
import {
  deriveSiren,
  type ConnectEInvoiceInput,
  type EInvoiceConnectionDto,
  type EInvoiceEnvironment,
  type EInvoiceErrorBody,
  type EInvoiceErrorCode,
} from "@kessel/shared";
import {
  decryptEInvoiceCredentials,
  encryptEInvoiceCredentials,
  isEInvoiceKeyringConfigured,
} from "./einvoice-credentials";

// EInvoiceConnectionService : connexion de l'org à la plateforme agréée (EINV-01, D-05).
//
// Règles :
//  - Rien n'est écrit avant un test de connexion réussi, et le SIREN de la société de la PA doit être celui de l'org (A-16).
//  - Les identifiants sont chiffrés avant l'écriture, jamais relus par l'API : aucun DTO, aucune erreur, aucun journal
//    ne porte l'identifiant client, le secret, le chiffré ou la clé (T-06-512). Journaux : describeError seulement.
//  - Les jobs de 06-05 et 06-06 lisent les identifiants par loadActiveCredentials / loadActiveConnection.
//
// basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : seul connect l'utilise,
// pour UNE transaction qui couvre la connexion, les transmissions et leurs événements d'une seule org ; orgId est
// explicite dans chaque where et chaque data. Le reste passe par forOrg(orgId).

// Code machine de l'événement FAILED écrit au changement de compte : le web le traduit, aucune phrase n'est stockée.
export const CONNECTION_REPLACED_EVENT_REASON = "CONNECTION_REPLACED";

// Transmissions suivies sur l'ancien compte de la PA : non terminales et déjà acceptées par la PA.
const TRACKED_TRANSMISSION_STATUSES = ["SUBMITTED", "DEPOSITED"] as const;

// Transmissions en cours d'envoi dont un appel à la PA a déjà été lancé (submitStartedAt non nul, pas d'identifiant PA) :
// l'envoi a pu aboutir sur l'ancien compte avec une réponse perdue. Les chercher chez le nouveau compte puis les renvoyer
// créerait un doublon (la PA n'offre aucune idempotence, D-09) : elles passent aussi FAILED CONNECTION_REPLACED.
const AMBIGUOUS_IN_FLIGHT_STATUSES = ["PENDING", "SUBMITTING"] as const;

type ConnectionErrorCode = Extract<
  EInvoiceErrorCode,
  | "INVALID_CREDENTIALS"
  | "SIREN_MISMATCH"
  | "UNSUPPORTED_COMPANY"
  | "UNAVAILABLE"
  | "UNKNOWN"
  | "NOT_CONFIGURED"
  | "ORG_SIREN_MISSING"
  | "NOT_CONNECTED"
>;

const ERROR_MESSAGES: Record<ConnectionErrorCode, string> = {
  INVALID_CREDENTIALS: "Identifiant ou secret refusé par la plateforme agréée.",
  SIREN_MISMATCH: "Le SIREN de la société de la plateforme agréée ne correspond pas à celui de l'organisation.",
  UNSUPPORTED_COMPANY: "Cette société n'est pas prise en charge par la plateforme agréée.",
  UNAVAILABLE: "La plateforme agréée est indisponible, réessayez plus tard.",
  UNKNOWN: "Réponse inattendue de la plateforme agréée.",
  NOT_CONFIGURED: "Le chiffrement des identifiants n'est pas configuré sur cette instance.",
  ORG_SIREN_MISSING: "Renseignez le SIRET de l'organisation avant de connecter une plateforme agréée.",
  NOT_CONNECTED: "Aucune connexion à une plateforme agréée.",
};

// Clés du catalogue API (fr/en) : une clé statique par code, le filtre global traduit `message` selon la langue de la requête.
const ERROR_KEYS: Record<ConnectionErrorCode, string> = {
  INVALID_CREDENTIALS: "api.einvoicing.connection.invalid_credentials",
  SIREN_MISMATCH: "api.einvoicing.connection.siren_mismatch",
  UNSUPPORTED_COMPANY: "api.einvoicing.connection.unsupported_company",
  UNAVAILABLE: "api.einvoicing.connection.unavailable",
  UNKNOWN: "api.einvoicing.connection.unknown",
  NOT_CONFIGURED: "api.einvoicing.connection.not_configured",
  ORG_SIREN_MISSING: "api.einvoicing.connection.org_siren_missing",
  NOT_CONNECTED: "api.einvoicing.connection.not_connected",
};

type ExceptionClass = new (body: EInvoiceErrorBody & { i18nKey: string }) => HttpException;

const EXCEPTION_BY_CODE: Record<ConnectionErrorCode, ExceptionClass> = {
  INVALID_CREDENTIALS: UnprocessableEntityException,
  SIREN_MISMATCH: UnprocessableEntityException,
  UNSUPPORTED_COMPANY: UnprocessableEntityException,
  ORG_SIREN_MISSING: UnprocessableEntityException,
  UNAVAILABLE: ServiceUnavailableException,
  NOT_CONFIGURED: ServiceUnavailableException,
  UNKNOWN: BadGatewayException,
  NOT_CONNECTED: ConflictException,
};

function einvoiceError(code: ConnectionErrorCode, extra: Pick<EInvoiceErrorBody, "paSiren" | "orgSiren"> = {}): HttpException {
  return new EXCEPTION_BY_CODE[code]({ code, message: ERROR_MESSAGES[code], i18nKey: ERROR_KEYS[code], ...extra });
}

interface PaAccount {
  env: string | null;
  companySiren: string | null;
}

// Le compte de la PA est le couple (environnement, SIREN de la société). Pas de ligne ou couple jamais enregistré :
// rien à invalider, donc « même compte ». Une ligne DISCONNECTED garde son couple (la déconnexion le conserve).
export function isSamePaAccount(stored: PaAccount | null, next: { env: string; companySiren: string }): boolean {
  if (stored === null || stored.env === null || stored.companySiren === null) return true;
  return stored.env === next.env && stored.companySiren === next.companySiren;
}

export interface ActiveEInvoiceConnection {
  creds: PaCredentials;
  env: string;
  companySiren: string;
  lastEventId: bigint | null;
}

@Injectable()
export class EInvoiceConnectionService {
  private readonly logger = new Logger(EInvoiceConnectionService.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(PA_PORT) private readonly pa: PaPort) {}

  async getForOwner(orgId: string): Promise<EInvoiceConnectionDto> {
    const row = await forOrg(orgId).eInvoiceConnection.findFirst();
    const orgSiren = await this.loadOrgSiren(orgId);

    const state = row?.status === "ACTIVE" ? "connected" : row?.status === "BLOCKED" ? "blocked" : "none";
    if (!row || state === "none") {
      return {
        state: "none",
        provider: row?.provider ?? "SUPER_PDP",
        env: null,
        companySiren: null,
        orgSiren,
        lastTestAt: null,
        lastTestOk: null,
        activatedAt: null,
      };
    }
    return {
      state,
      provider: row.provider,
      env: row.env as EInvoiceEnvironment | null,
      companySiren: row.companySiren,
      orgSiren,
      lastTestAt: row.lastTestAt?.toISOString() ?? null,
      lastTestOk: row.lastTestOk,
      activatedAt: row.activatedAt?.toISOString() ?? null,
    };
  }

  async connect(orgId: string, input: ConnectEInvoiceInput): Promise<EInvoiceConnectionDto> {
    if (!isEInvoiceKeyringConfigured()) throw einvoiceError("NOT_CONFIGURED");

    const orgSiren = await this.loadOrgSiren(orgId);
    if (orgSiren === null) throw einvoiceError("ORG_SIREN_MISSING");

    const creds: PaCredentials = { clientId: input.clientId, clientSecret: input.clientSecret };
    const result = await this.runTest(creds);
    if (!result.ok) throw einvoiceError(result.code);
    if (result.companySiren !== orgSiren) {
      throw einvoiceError("SIREN_MISMATCH", { paSiren: result.companySiren, orgSiren });
    }

    const { cipher, keyId } = encryptEInvoiceCredentials(creds);
    await this.persistConnection(orgId, { cipher, keyId, env: result.env, companySiren: result.companySiren });
    return this.getForOwner(orgId);
  }

  async test(orgId: string): Promise<EInvoiceConnectionDto> {
    const stored = await this.readStored(orgId);
    if (!stored || stored.status === "DISCONNECTED" || !stored.credentialsCipher || !stored.credentialsKeyId) {
      throw einvoiceError("NOT_CONNECTED");
    }
    const creds = this.decryptOrThrow(stored.credentialsCipher, stored.credentialsKeyId);

    const result = await this.runTest(creds);
    const now = new Date();
    const scoped = forOrg(orgId);
    // Écritures conditionnées à l'état lu : une déconnexion (ou un remplacement d'identifiants) pendant l'appel à la PA
    // n'est jamais annulée par ce résultat tardif. Zéro ligne touchée = plus de connexion exploitable.
    const stillConnected = {
      status: { in: ["ACTIVE", "BLOCKED"] as Array<"ACTIVE" | "BLOCKED"> },
      credentialsCipher: stored.credentialsCipher,
    };
    if (result.ok) {
      const { count } = await scoped.eInvoiceConnection.updateMany({
        where: stillConnected,
        data: { status: "ACTIVE", lastTestAt: now, lastTestOk: true, lastTestErrorCode: null },
      });
      if (count === 0) throw einvoiceError("NOT_CONNECTED");
      return this.getForOwner(orgId);
    }
    // Seul un refus d'identifiants bloque la connexion : une indisponibilité de la PA n'est pas la faute de l'owner.
    await scoped.eInvoiceConnection.updateMany({
      where: stillConnected,
      data: {
        ...(result.code === "INVALID_CREDENTIALS" ? { status: "BLOCKED" as const } : {}),
        lastTestAt: now,
        lastTestOk: false,
        lastTestErrorCode: result.code,
      },
    });
    throw einvoiceError(result.code);
  }

  // Efface chiffré et identifiant de clé ; garde curseur, environnement et SIREN (comparaison à la reconnexion, A-17).
  // Les transmissions en file restent en file : ce service n'y touche pas.
  async disconnect(orgId: string): Promise<void> {
    await forOrg(orgId).eInvoiceConnection.updateMany({
      data: { status: "DISCONNECTED", credentialsCipher: null, credentialsKeyId: null },
    });
  }

  async loadActiveCredentials(orgId: string): Promise<PaCredentials | null> {
    return (await this.loadActiveConnection(orgId))?.creds ?? null;
  }

  // UNE seule lecture de la ligne : identifiants déchiffrés et compte de la PA viennent du même état.
  async loadActiveConnection(orgId: string): Promise<ActiveEInvoiceConnection | null> {
    const row = await this.readStored(orgId);
    if (
      !row ||
      row.status !== "ACTIVE" ||
      !row.credentialsCipher ||
      !row.credentialsKeyId ||
      !row.env ||
      !row.companySiren
    ) {
      return null;
    }
    try {
      return {
        creds: decryptEInvoiceCredentials(row.credentialsCipher, row.credentialsKeyId),
        env: row.env,
        companySiren: row.companySiren,
        lastEventId: row.lastEventId,
      };
    } catch (error: unknown) {
      this.logger.error(`Identifiants PA illisibles pour une org : ${JSON.stringify(describeError(error))}`);
      // Clé retirée du trousseau ou trousseau absent : sans ce passage en BLOCKED, la connexion resterait ACTIVE et
      // l'envoi serait reprogrammé sans fin, sans signal pour l'owner. BLOCKED la sort de la réclamation et du relevé,
      // la page de connexion affiche l'état « à rétablir », et un test réussi (clé remise) la réactive.
      await this.markBlocked(orgId, "NOT_CONFIGURED");
      return null;
    }
  }

  async markBlocked(orgId: string, code: string): Promise<void> {
    await forOrg(orgId).eInvoiceConnection.updateMany({
      where: { status: { in: ["ACTIVE", "BLOCKED"] } },
      data: { status: "BLOCKED", lastTestOk: false, lastTestErrorCode: code },
    });
  }

  private readStored(orgId: string) {
    return forOrg(orgId).eInvoiceConnection.findFirst();
  }

  // SIREN de l'org dérivé de son SIRET (le schéma ne porte pas de colonne siren).
  private async loadOrgSiren(orgId: string): Promise<string | null> {
    const org = await basePrisma.organization.findUnique({ where: { id: orgId }, select: { siret: true } });
    return deriveSiren(org?.siret);
  }

  private decryptOrThrow(cipher: string, keyId: string): PaCredentials {
    try {
      return decryptEInvoiceCredentials(cipher, keyId);
    } catch (error: unknown) {
      // Clé perdue ou trousseau mal tourné : problème de configuration de l'instance, pas de l'owner.
      this.logger.error(`Déchiffrement des identifiants PA impossible : ${JSON.stringify(describeError(error))}`);
      throw einvoiceError("NOT_CONFIGURED");
    }
  }

  // Un adaptateur qui lève (hors résultat codé) devient UNKNOWN ; le message d'origine n'est jamais relayé.
  private async runTest(creds: PaCredentials): Promise<PaConnectionTestResult> {
    try {
      return await this.pa.testConnection(creds);
    } catch (error: unknown) {
      this.logger.error(`Test de connexion PA en erreur : ${JSON.stringify(describeError(error))}`);
      return { ok: false, code: "UNKNOWN" };
    }
  }

  // Upsert + changement de compte en UNE transaction. Compte différent de celui enregistré : curseur remis à zéro et
  // transmissions suivies (SUBMITTED, DEPOSITED) passées FAILED CONNECTION_REPLACED, paInvoiceId conservé (06-05 refuse
  // alors le renvoi d'un fichier que la PA a accepté, D-11). Même sort pour PENDING et SUBMITTING dont l'envoi a déjà
  // commencé (submitStartedAt non nul) : jamais renvoyées vers le nouveau compte. PENDING et SUBMITTING qui n'ont jamais
  // appelé la PA (submitStartedAt nul) ne bougent pas : leur premier envoi part vers le nouveau compte. Les statuts
  // terminaux ne bougent pas.
  private async persistConnection(
    orgId: string,
    next: { cipher: string; keyId: string; env: string; companySiren: string },
  ): Promise<void> {
    const now = new Date();
    await basePrisma.$transaction(async (tx) => {
      // Même verrou de ligne que le PATCH des réglages (assertSirenMatchesPaConnection) : le SIRET relu ici ne peut plus
      // changer avant la fin de la transaction, et un PATCH concurrent verra la connexion écrite.
      await tx.$queryRaw`SELECT "id" FROM "organization" WHERE "id" = ${orgId} FOR UPDATE`;
      const org = await tx.organization.findUnique({ where: { id: orgId }, select: { siret: true } });
      const currentSiren = deriveSiren(org?.siret);
      if (currentSiren === null) throw einvoiceError("ORG_SIREN_MISSING");
      if (currentSiren !== next.companySiren) {
        throw einvoiceError("SIREN_MISMATCH", { paSiren: next.companySiren, orgSiren: currentSiren });
      }

      const existing = await tx.eInvoiceConnection.findFirst({
        where: { orgId },
        select: { env: true, companySiren: true, status: true, activatedAt: true },
      });
      const sameAccount = isSamePaAccount(existing, next);
      // activatedAt ne recule pas pour un simple remplacement d'identifiants d'une connexion continue du même compte.
      const keepsActivation =
        sameAccount && existing?.activatedAt != null && (existing.status === "ACTIVE" || existing.status === "BLOCKED");

      const credentialData = {
        status: "ACTIVE" as const,
        credentialsCipher: next.cipher,
        credentialsKeyId: next.keyId,
        env: next.env,
        companySiren: next.companySiren,
        lastTestAt: now,
        lastTestOk: true,
        lastTestErrorCode: null,
      };
      await tx.eInvoiceConnection.upsert({
        where: { orgId },
        create: { orgId, ...credentialData, activatedAt: now },
        update: {
          ...credentialData,
          ...(keepsActivation ? {} : { activatedAt: now }),
          ...(sameAccount ? {} : { lastEventId: null }),
        },
      });
      if (sameAccount) return;

      // Lignes jamais envoyées : elles gardent leur état et repartent vers le nouveau compte, mais leur bail est levé.
      // Un travailleur en cours (identifiants de l'ancien compte déjà chargés) échoue alors à sa transition conditionnée
      // au bail et n'appelle jamais la PA ; la ligne est réclamée de nouveau avec les nouveaux identifiants.
      await tx.invoiceTransmission.updateMany({
        where: { orgId, status: { in: [...AMBIGUOUS_IN_FLIGHT_STATUSES] }, submitStartedAt: null, lockedUntil: { not: null } },
        data: { lockedUntil: null },
      });

      const replaceable: Prisma.InvoiceTransmissionWhereInput = {
        orgId,
        OR: [
          { status: { in: [...TRACKED_TRANSMISSION_STATUSES] } },
          { status: { in: [...AMBIGUOUS_IN_FLIGHT_STATUSES] }, submitStartedAt: { not: null }, paInvoiceId: null },
        ],
      };
      const tracked = await tx.invoiceTransmission.findMany({ where: replaceable, select: { id: true } });
      if (tracked.length === 0) return;
      const ids = tracked.map((row) => row.id);
      await tx.invoiceTransmission.updateMany({
        where: { AND: [replaceable, { id: { in: ids } }] },
        data: {
          status: "FAILED",
          reasonCode: CONNECTION_REPLACED_EVENT_REASON,
          lockedUntil: null,
          nextAttemptAt: null,
          lastEventAt: now,
        },
      });
      await tx.invoiceTransmissionEvent.createMany({
        data: ids.map((transmissionId) => ({
          orgId,
          transmissionId,
          kind: "FAILED" as const,
          reason: CONNECTION_REPLACED_EVENT_REASON,
          occurredAt: now,
        })),
      });
    });
  }
}
