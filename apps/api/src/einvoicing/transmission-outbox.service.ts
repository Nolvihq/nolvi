import { Injectable, Logger } from "@nestjs/common";
import { describeError } from "@kessel/auth";
import { basePrisma, type Prisma } from "@kessel/db";
import { toInvoiceDto, type InvoiceIssuedHook, type IssueInvoiceRow } from "@kessel/invoicing";
import { InvoiceDocType, InvoiceStatus, type InvoiceDto } from "@kessel/shared";
import { classifyTransmissionScope, type TransmissionScopeBuyer } from "./transmission-scope";

// TransmissionOutboxService : corps du crochet d'émission (INVOICE_ISSUED_HOOK) et rattrapage (EINV-02, D-07).
//
// Le crochet tourne DANS la transaction d'émission (non scopée par forOrg) : il n'écrit qu'une ligne d'outbox
// (plus son événement QUEUED), sans aucun appel réseau. L'envoi lui-même est le travail du cron de 06-05.
//
// basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : le crochet utilise la
// transaction de l'appelant ; le rattrapage fait une requête inter-org bornée (une page de 100 factures par
// connexion). Dans les deux cas orgId est explicite dans chaque where et chaque data, tiré de la connexion ou du
// DTO émis (lui-même lu sous { id, orgId }).
//
// Hypothèse signalée (sonde de bord, Open Question 3) : un document émis avant activatedAt n'est jamais transmis,
// ni par le crochet (pas de connexion à ce moment) ni par le rattrapage (filtre issuedAt >= activatedAt).

// Une connexion BLOCKED met encore en file (la notice des réglages l'annonce) ; DISCONNECTED ou absente : rien.
const QUEUEING_CONNECTION_STATUSES = ["ACTIVE", "BLOCKED"] as const;
const RECONCILE_PAGE_SIZE = 100;
const PRISMA_UNIQUE_VIOLATION = "P2002";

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

@Injectable()
export class TransmissionOutboxService implements InvoiceIssuedHook {
  private readonly logger = new Logger(TransmissionOutboxService.name);

  async onIssued(tx: Prisma.TransactionClient, dto: InvoiceDto): Promise<void> {
    const connection = await tx.eInvoiceConnection.findFirst({
      where: { orgId: dto.orgId, status: { in: [...QUEUEING_CONNECTION_STATUSES] } },
      select: { id: true },
    });
    if (!connection) return;

    const scope = classifyTransmissionScope({
      buyer: readBuyer(dto.buyerSnapshot),
      correctsRejectedOrRefused: await this.correctsRejectedOrRefused(tx, dto),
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
  }

  // Filet de sécurité du crochet (cron de 10 minutes) : crée la ligne manquante d'un document ISSUED ou PAID émis
  // après l'activation de la connexion. Retourne le nombre de lignes créées.
  async reconcile(_now: Date): Promise<number> {
    const connections = await basePrisma.eInvoiceConnection.findMany({
      where: { status: { in: [...QUEUEING_CONNECTION_STATUSES] }, activatedAt: { not: null } },
      select: { orgId: true, activatedAt: true },
    });
    let created = 0;
    for (const { orgId, activatedAt } of connections) {
      if (activatedAt === null) continue;
      const missing = await basePrisma.invoice.findMany({
        where: {
          orgId,
          status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PAID] },
          issuedAt: { gte: activatedAt },
          transmission: null,
        },
        include: { lines: true },
        orderBy: { issuedAt: "asc" },
        take: RECONCILE_PAGE_SIZE,
      });
      for (const row of missing) {
        const dto = toInvoiceDto(row as unknown as IssueInvoiceRow);
        try {
          // Une seule ligne par transaction : la violation d'unicité n'abîme que la facture concernée.
          await basePrisma.$transaction((tx) => this.onIssued(tx, dto));
          created += 1;
        } catch (error: unknown) {
          // Course avec le crochet ou un autre passage : la ligne existe déjà (unique invoiceId), facture sautée.
          if (isUniqueViolation(error)) continue;
          const { name, code } = describeError(error);
          this.logger.error(`Rattrapage de transmission en échec (${code ? `${name} ${code}` : name})`);
        }
      }
    }
    return created;
  }

  // A-22 : un avoir dont la facture d'origine est REJECTED ou REFUSED n'est pas transmis (l'origine n'a jamais été
  // acceptée par la PA, l'avoir n'aurait rien à corriger). Toute autre issue de l'origine : transmission normale.
  private async correctsRejectedOrRefused(tx: Prisma.TransactionClient, dto: InvoiceDto): Promise<boolean> {
    if (dto.docType !== InvoiceDocType.CREDIT_NOTE || dto.correctedInvoiceId === null) return false;
    const original = await tx.invoiceTransmission.findFirst({
      where: { orgId: dto.orgId, invoiceId: dto.correctedInvoiceId },
      select: { status: true },
    });
    return original?.status === "REJECTED" || original?.status === "REFUSED";
  }
}
