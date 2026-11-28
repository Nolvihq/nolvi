import { Inject, Injectable, Logger } from "@nestjs/common";
import { formatLoggedError } from "@kessel/auth";
import { basePrisma, type Prisma } from "@kessel/db";
import { PA_PORT, type PaPort } from "@kessel/einvoicing";
import { toInvoiceDto, type InvoiceIssuedHook, type IssueInvoiceRow } from "@kessel/invoicing";
import { InvoiceDocType, InvoiceStatus, type InvoiceDto } from "@kessel/shared";
import { CollectionNoticeService } from "./collection-notice.service";
import { CONNECTION_REPLACED_EVENT_REASON } from "./einvoice-connection.service";
import { classifyTransmissionScope, type TransmissionScopeBuyer } from "./transmission-scope";

// TransmissionOutboxService : corps du crochet d'émission (INVOICE_ISSUED_HOOK) et rattrapage (EINV-02, D-07).
//
// Le crochet tourne DANS la transaction d'émission (non scopée par forOrg) : il n'écrit qu'une ligne d'outbox
// (plus son événement QUEUED), sans aucun appel réseau. L'envoi lui-même est le travail du cron de 06-05.
//
// basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : le crochet utilise la
// transaction de l'appelant ; le rattrapage fait des requêtes inter-org bornées (au plus reconcileLimits.maxPages
// pages de reconcileLimits.pageSize factures par connexion et par passage). Dans les deux cas orgId est explicite
// dans chaque where et chaque data, tiré de la connexion ou du DTO émis (lui-même lu sous { id, orgId }).
//
// Hypothèse signalée (sonde de bord, Open Question 3) : un document émis avant activatedAt n'est jamais transmis,
// ni par le crochet (pas de connexion à ce moment) ni par le rattrapage (filtre issuedAt >= activatedAt).

// Une connexion BLOCKED met encore en file (la notice des réglages l'annonce) ; DISCONNECTED ou absente : rien.
const QUEUEING_CONNECTION_STATUSES = ["ACTIVE", "BLOCKED"] as const;
const RECONCILE_PAGE_SIZE = 100;
// Nombre de pages lues par org et par passage : borne le travail d'un cron (06 POSTFIX M6), le passage suivant reprend.
const RECONCILE_MAX_PAGES = 10;
const PRISMA_UNIQUE_VIOLATION = "P2002";

interface ReconcileCursor {
  issuedAt: Date;
  id: string;
}

// buyerSnapshot est typé unknown dans le DTO : on ne retient que les trois champs lus, jamais le client vivant.
function readBuyer(snapshot: unknown): TransmissionScopeBuyer | null {
  if (snapshot === null || typeof snapshot !== "object") return null;
  const raw = snapshot as Record<string, unknown>;
  return {
    siren: typeof raw.siren === "string" ? raw.siren : null,
    isPublicEntity: raw.isPublicEntity === true,
    country: typeof raw.country === "string" ? raw.country : "FR",
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === PRISMA_UNIQUE_VIOLATION;
}

// FAILED que la PA n'a jamais acceptée. CONNECTION_REPLACED est exclu : l'envoi a pu aboutir sur l'ancien compte
// (identifiant PA inconnu de Kessel), l'avoir reste alors transmis.
function isNeverAccepted(original: { status: string; paInvoiceId: string | null; reasonCode: string | null } | null): boolean {
  return (
    original !== null &&
    original.status === "FAILED" &&
    original.paInvoiceId === null &&
    original.reasonCode !== CONNECTION_REPLACED_EVENT_REASON
  );
}

@Injectable()
export class TransmissionOutboxService implements InvoiceIssuedHook {
  private readonly logger = new Logger(TransmissionOutboxService.name);
  // Taille et nombre de pages du rattrapage. Modifiable pour les tests seulement (comme ExportRunner.limits) : jamais
  // écrit hors des specs. Plafond par passage : pageSize x maxPages = 1000 factures par organisation ; chaque passage
  // repart de l'origine du curseur, donc plus de 1000 lignes qui échouent en permanence (toInvoiceDto qui lève)
  // masqueraient encore les suivantes.
  readonly reconcileLimits = { pageSize: RECONCILE_PAGE_SIZE, maxPages: RECONCILE_MAX_PAGES };

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(CollectionNoticeService) private readonly collection: CollectionNoticeService,
    @Inject(PA_PORT) private readonly pa: PaPort,
  ) {}

  async onIssued(tx: Prisma.TransactionClient, dto: InvoiceDto): Promise<void> {
    const connection = await tx.eInvoiceConnection.findFirst({
      where: { orgId: dto.orgId, status: { in: [...QUEUEING_CONNECTION_STATUSES] } },
      select: { id: true },
    });
    if (!connection) return;

    const original = await this.originalTransmission(tx, dto);
    const scope = classifyTransmissionScope({
      buyer: readBuyer(dto.buyerSnapshot),
      correctsRejectedOrRefused: original?.status === "REJECTED" || original?.status === "REFUSED",
      correctsUnaccepted: isNeverAccepted(original),
      // Un acheteur public n'est transmis que si la PA sait router le B2G (D-14) ; sinon NOT_APPLICABLE PUBLIC_ENTITY.
      supportsB2G: this.pa.capabilities.b2g,
    });

    if (!scope.inScope) {
      await tx.invoiceTransmission.create({
        data: { orgId: dto.orgId, invoiceId: dto.id, status: "NOT_APPLICABLE", reasonCode: scope.reason },
      });
      return;
    }
    const now = new Date();
    await tx.invoiceTransmission.create({
      data: {
        orgId: dto.orgId,
        invoiceId: dto.id,
        status: "PENDING",
        nextAttemptAt: now,
        lastEventAt: now,
        events: { create: { orgId: dto.orgId, kind: "QUEUED", occurredAt: now } },
      },
    });
    // Facture d'acompte 386 née PAYÉE (chemin principal du 212 d'un acompte, EINV-04) : sa notice naît dans la même
    // transaction d'émission. Atteint aussi par le rattrapage d'une facture payée dont la transmission est créée tard.
    if (dto.status === InvoiceStatus.PAID) await this.collection.onPaid(tx, dto.orgId, dto.id);
  }

  // Filet de sécurité du crochet (cron de 10 minutes) : crée la ligne manquante d'un document ISSUED ou PAID émis
  // après l'activation de la connexion. Retourne le nombre de lignes créées.
  async reconcile(): Promise<number> {
    const connections = await basePrisma.eInvoiceConnection.findMany({
      where: { status: { in: [...QUEUEING_CONNECTION_STATUSES] }, activatedAt: { not: null } },
      select: { orgId: true, activatedAt: true },
    });
    let created = 0;
    for (const { orgId, activatedAt } of connections) {
      if (activatedAt === null) continue;
      try {
        created += await this.reconcileOrg(orgId, activatedAt);
      } catch (error: unknown) {
        // Une org en échec n'arrête jamais le rattrapage des suivantes.
        this.logError("Rattrapage de transmission d'une org en échec", error);
      }
    }
    return created;
  }

  // Parcourt les factures manquantes page après page, par curseur sur (issuedAt, id) : une ligne qui échoue toujours
  // ne garde plus la tête de la page, celles qui la suivent sont atteintes (06 POSTFIX M6). Au plus maxPages pages.
  private async reconcileOrg(orgId: string, activatedAt: Date): Promise<number> {
    const { pageSize, maxPages } = this.reconcileLimits;
    let created = 0;
    let after: ReconcileCursor | null = null;
    for (let page = 0; page < maxPages; page += 1) {
      const missing = await this.missingPage(orgId, activatedAt, after, pageSize);
      for (const row of missing) created += await this.reconcileRow(row as unknown as IssueInvoiceRow);
      const last = missing[missing.length - 1];
      if (missing.length < pageSize || !last?.issuedAt) break;
      after = { issuedAt: last.issuedAt, id: last.id };
    }
    return created;
  }

  // Une page de factures sans transmission, après le curseur (issuedAt puis id : ordre total, sans trou ni doublon).
  private missingPage(orgId: string, activatedAt: Date, after: ReconcileCursor | null, take: number) {
    return basePrisma.invoice.findMany({
      where: {
        orgId,
        status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PAID] },
        issuedAt: { gte: activatedAt },
        transmission: null,
        ...(after && {
          OR: [{ issuedAt: { gt: after.issuedAt } }, { issuedAt: after.issuedAt, id: { gt: after.id } }],
        }),
      },
      include: { lines: true },
      orderBy: [{ issuedAt: "asc" }, { id: "asc" }],
      take,
    });
  }

  // Retourne 1 si la ligne de transmission a été créée, 0 si la facture est sautée (illisible, déjà transmise).
  private async reconcileRow(row: IssueInvoiceRow): Promise<number> {
    try {
      // Le mapping est DANS le try : une ligne illisible est sautée et journalisée, jamais bloquante pour les autres.
      const dto = toInvoiceDto(row);
      // Une seule ligne par transaction : la violation d'unicité n'abîme que la facture concernée.
      await basePrisma.$transaction((tx) => this.onIssued(tx, dto));
      return 1;
    } catch (error: unknown) {
      // Course avec le crochet ou un autre passage : la ligne existe déjà (unique invoiceId), facture sautée.
      if (!isUniqueViolation(error)) this.logError("Rattrapage de transmission en échec", error);
      return 0;
    }
  }

  private logError(context: string, error: unknown): void {
    this.logger.error(`${context} (${formatLoggedError(error)})`);
  }

  // A-22 : un avoir dont la facture d'origine n'a jamais été acceptée par la PA n'est pas transmis (il n'aurait rien à
  // corriger chez l'acheteur) : origine REJECTED ou REFUSED, ou FAILED sans identifiant PA (pré-contrôle refusé,
  // essais épuisés, fichier non prêt). Toute autre issue de l'origine : transmission normale.
  private async originalTransmission(
    tx: Prisma.TransactionClient,
    dto: InvoiceDto,
  ): Promise<{ status: string; paInvoiceId: string | null; reasonCode: string | null } | null> {
    if (dto.docType !== InvoiceDocType.CREDIT_NOTE || dto.correctedInvoiceId === null) return null;
    return tx.invoiceTransmission.findFirst({
      where: { orgId: dto.orgId, invoiceId: dto.correctedInvoiceId },
      select: { status: true, paInvoiceId: true, reasonCode: true },
    });
  }
}
