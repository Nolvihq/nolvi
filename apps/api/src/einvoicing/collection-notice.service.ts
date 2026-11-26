import { Injectable, Logger } from "@nestjs/common";
import { describeError } from "@kessel/auth";
import { basePrisma, type Prisma } from "@kessel/db";
import { toInvoiceDto, type IssueInvoiceRow } from "@kessel/invoicing";
import { parisToday } from "@kessel/shared";
import { NON_RESENDABLE_NOTICE_CODES, UNREADABLE_INVOICE_CODE, buildCollectionNotice } from "./collection-notice";

// CollectionNoticeService : création de la ligne d'outbox du statut « Encaissée » (212) au moment où une facture
// passe PAYÉE (EINV-04, D-01, D-02), et rattrapage des lignes qu'un crochet aurait manquées.
//
// Politique ATOMIQUE : onPaid tourne DANS la transaction du paiement (webhook Stripe, marquage manuel de l'owner,
// émission d'un acompte 386 né payé), sans aucun appel réseau. Il ne lève jamais pour une raison métier (le
// constructeur pur renvoie due: false, une exception de lecture des instantanés devient une notice FAILED,
// l'insertion est ON CONFLICT DO NOTHING : une violation d'unicité attrapée abîmerait la transaction de paiement). Il ne peut échouer que sur une erreur de base, qui ferait de toute façon
// échouer la mise à jour PAID de la même transaction : la notice et le paiement réussissent ou échouent ensemble.
//
// La notice est créée quel que soit le statut courant de la transmission (PENDING, SUBMITTED, FAILED...) sauf
// NOT_APPLICABLE : l'envoi (07-10) n'a lieu que lorsque la transmission est DEPOSITED, donc une facture payée ne
// perd jamais son 212. Le rattrapage (toutes les 10 minutes) crée la ligne d'une facture payée dont le crochet a
// été manqué.
//
// basePrisma revu ici (AGENTS.md : « un nouvel usage du client brut demande une revue ») : onPaid utilise la
// transaction de l'appelant ; le rattrapage fait une requête inter-org bornée (une page de 100 factures par
// connexion). Dans les deux cas orgId est explicite dans chaque where et chaque data (T-07-27).

const QUEUEING_CONNECTION_STATUSES = ["ACTIVE", "BLOCKED"] as const;
const RECONCILE_PAGE_SIZE = 100;
const PRISMA_UNIQUE_VIOLATION = "P2002";

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === PRISMA_UNIQUE_VIOLATION;
}

type NoticeRow = Omit<Prisma.InvoiceCollectionNoticeCreateManyInput, "status"> & {
  status: "QUEUED" | "FAILED" | "NOT_DUE";
};

@Injectable()
export class CollectionNoticeService {
  private readonly logger = new Logger(CollectionNoticeService.name);

  // Crée (au plus une fois) la notice d'une facture qui vient de passer PAYÉE, dans la transaction de l'appelant.
  async onPaid(tx: Prisma.TransactionClient, orgId: string, invoiceId: string): Promise<void> {
    const transmission = await tx.invoiceTransmission.findFirst({
      where: { orgId, invoiceId },
      select: { id: true, status: true },
    });
    if (!transmission || transmission.status === "NOT_APPLICABLE") return;

    const invoice = await tx.invoice.findFirst({ where: { id: invoiceId, orgId }, include: { lines: true } });
    if (!invoice) return;

    const now = new Date();
    const row = this.safeBuildRow(orgId, invoiceId, transmission.id, invoice, now);

    // ON CONFLICT DO NOTHING (skipDuplicates) : un rejeu du paiement ne crée pas de seconde notice et n'abîme pas la
    // transaction de paiement, contrairement à une violation d'unicité attrapée.
    const inserted = await tx.invoiceCollectionNotice.createMany({ data: [row], skipDuplicates: true });
    if (inserted.count !== 1 || row.status === "NOT_DUE") return;

    await tx.invoiceTransmissionEvent.create({
      data: {
        orgId,
        transmissionId: transmission.id,
        kind: row.status === "QUEUED" ? "COLLECTION_QUEUED" : "COLLECTION_FAILED",
        occurredAt: now,
      },
    });
  }

  // WR-03 : la partie pure (lecture des instantanés JSON figés) ne doit jamais faire échouer le paiement : une exception
  // devient une notice FAILED non renvoyable (visible, WR-02) au lieu de remonter dans la transaction du webhook ou du
  // marquage manuel. Aucun appel Prisma ici : une instruction échouée abîmerait la transaction Postgres.
  private safeBuildRow(
    orgId: string,
    invoiceId: string,
    transmissionId: string,
    invoice: { paidAt: Date | null },
    now: Date,
  ): NoticeRow {
    try {
      const dto = toInvoiceDto(invoice as unknown as IssueInvoiceRow);
      return this.buildRow(orgId, invoiceId, transmissionId, dto, now);
    } catch (error: unknown) {
      this.logError("Construction de la notice d'encaissement en échec", error);
      const paidAt = invoice.paidAt !== null && !Number.isNaN(invoice.paidAt.getTime()) ? invoice.paidAt : now;
      return {
        orgId,
        invoiceId,
        transmissionId,
        status: "FAILED",
        reportedData: [],
        paidOn: parisToday(paidAt),
        lastErrorCode: UNREADABLE_INVOICE_CODE,
      };
    }
  }

  private buildRow(
    orgId: string,
    invoiceId: string,
    transmissionId: string,
    dto: ReturnType<typeof toInvoiceDto>,
    now: Date,
  ): NoticeRow {
    const base = { orgId, invoiceId, transmissionId };
    const decision = buildCollectionNotice(dto);
    if (decision.due) {
      return {
        ...base,
        status: "QUEUED",
        reportedData: decision.amounts.map((a) => ({ vatRatePercent: a.vatRatePercent, amount: a.amount })),
        paidOn: decision.paidOn,
        nextAttemptAt: now,
      };
    }
    // paidOn est obligatoire en base même pour une ligne non exigible : jour de Paris du paiement, à défaut du jour.
    const paidAt = dto.paidAt === null ? null : new Date(dto.paidAt);
    const paidOn = parisToday(paidAt !== null && !Number.isNaN(paidAt.getTime()) ? paidAt : now);
    return {
      ...base,
      status: NON_RESENDABLE_NOTICE_CODES.includes(decision.reason) ? "FAILED" : "NOT_DUE",
      reportedData: [],
      paidOn,
      lastErrorCode: decision.reason,
    };
  }

  // Filet de sécurité des crochets (cron de 10 minutes) : crée la notice d'une facture PAYÉE transmissible qui n'en a
  // pas. Les lignes NOT_DUE rendent chaque passage idempotent et évitent la famine de la page. Retourne le nombre de
  // factures traitées sans erreur.
  async reconcile(_now: Date): Promise<number> {
    const connections = await basePrisma.eInvoiceConnection.findMany({
      where: { status: { in: [...QUEUEING_CONNECTION_STATUSES] }, activatedAt: { not: null } },
      select: { orgId: true },
    });
    let created = 0;
    for (const { orgId } of connections) {
      try {
        created += await this.reconcileOrg(orgId);
      } catch (error: unknown) {
        // Une org en échec n'arrête jamais le rattrapage des suivantes.
        this.logError("Rattrapage des notices d'encaissement d'une org en échec", error);
      }
    }
    return created;
  }

  private async reconcileOrg(orgId: string): Promise<number> {
    const missing = await basePrisma.invoice.findMany({
      where: {
        orgId,
        status: "PAID",
        docType: "INVOICE",
        collectionNotice: null,
        transmission: { is: { status: { not: "NOT_APPLICABLE" } } },
      },
      select: { id: true },
      orderBy: { paidAt: "asc" },
      take: RECONCILE_PAGE_SIZE,
    });
    let created = 0;
    for (const { id } of missing) {
      try {
        // Une seule facture par transaction : une erreur n'abîme que la facture concernée.
        await basePrisma.$transaction((tx) => this.onPaid(tx, orgId, id));
        created += 1;
      } catch (error: unknown) {
        // Course avec le crochet : la notice existe déjà, facture sautée.
        if (isUniqueViolation(error)) continue;
        this.logError("Rattrapage de notice d'encaissement en échec", error);
      }
    }
    return created;
  }

  private logError(context: string, error: unknown): void {
    const { name, code } = describeError(error);
    this.logger.error(`${context} (${code ? `${name} ${code}` : name})`);
  }
}
