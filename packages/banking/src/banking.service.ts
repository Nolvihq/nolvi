// BankingService : persistance des relevés et des crédits d'une org. Toute requête passe par forOrg(orgId) (jamais le
// client brut). Ne connaît aucun autre domaine : les factures ouvertes lui sont passées en données par l'API, et la
// facture liée à un crédit n'est lue que sous forme réduite pour l'affichage.
//
// Journaux : jamais de libellé, de nom de payeur ni de compte (voir CLAUDE.md du paquet).

import { Injectable } from "@nestjs/common";
import { forOrg } from "@nolvi/db";
import {
  BANK_TRANSACTIONS_PAGE_SIZE,
  BankMatchKind,
  BankTransactionStatus,
  fromCents,
  parisToday,
  toCents,
  type BankStatementFormat,
  type BankTransactionDto,
  type BankTransactionInvoiceDto,
  type BankTransactionListDto,
  type InvoiceStatus,
} from "@nolvi/shared";
import type { MatchInput, MatchResult } from "./matcher";
import type { FingerprintedCredit } from "./types";

const DAY_START = "T00:00:00.000Z";
const ISO_DAY_LENGTH = 10;
// Crédits encore à traiter : ni validés ni ignorés.
const OPEN_STATUSES: BankTransactionStatus[] = [BankTransactionStatus.UNMATCHED, BankTransactionStatus.SUGGESTED];

/** Données d'un import à enregistrer : le relevé lu et ses crédits déjà munis de leur empreinte. */
export interface RecordImportInput {
  format: BankStatementFormat;
  accountLabel: string | null;
  periodFrom: string | null;
  periodTo: string;
  credits: readonly FingerprintedCredit[];
  createdById: string;
}

export interface RecordImportResult {
  importId: string;
  created: number;
  duplicates: number;
}

export interface ListTransactionsOptions {
  status?: BankTransactionStatus;
  page: number;
}

// Forme réduite de la facture liée à un crédit, lue sans détail de ligne.
interface LinkedInvoiceRow {
  id: string;
  invoiceNumber: string | null;
  status: InvoiceStatus;
  issuedAt: Date | null;
  ttcTotal: { toString(): string } | null;
  currency: string;
  clientOrg: { name: string } | null;
}

interface TransactionRow {
  id: string;
  importId: string;
  valueDate: Date;
  amountCents: number;
  currency: string;
  label: string;
  payerName: string | null;
  status: BankTransactionStatus;
  matchKind: BankTransactionDto["matchKind"];
  gapCents: number | null;
  invoiceId: string | null;
  decidedAt: Date | null;
}

const toDay = (date: Date): string => date.toISOString().slice(0, ISO_DAY_LENGTH);
const toDate = (day: string): Date => new Date(`${day}${DAY_START}`);
const toMoney = (cents: number): string => fromCents(cents).toFixed(2);

function toInvoiceDto(invoice: LinkedInvoiceRow): BankTransactionInvoiceDto {
  return {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    clientName: invoice.clientOrg?.name ?? null,
    ttcTotal: invoice.ttcTotal === null ? null : toMoney(toCents(invoice.ttcTotal.toString())),
    status: invoice.status,
    issuedDay: invoice.issuedAt === null ? null : parisToday(invoice.issuedAt),
  };
}

function toTransactionDto(row: TransactionRow, invoice: LinkedInvoiceRow | null): BankTransactionDto {
  const valueDay = toDay(row.valueDate);
  const linked = invoice === null ? null : toInvoiceDto(invoice);
  const isSuggested = row.status === BankTransactionStatus.SUGGESTED;
  const invoiceIsOpen = invoice !== null && invoice.status === "ISSUED";
  const confirmable =
    isSuggested &&
    invoiceIsOpen &&
    invoice.currency === row.currency &&
    linked !== null &&
    linked.issuedDay !== null &&
    valueDay >= linked.issuedDay;
  return {
    id: row.id,
    importId: row.importId,
    valueDate: valueDay,
    amount: toMoney(row.amountCents),
    currency: row.currency,
    label: row.label,
    payerName: row.payerName,
    status: row.status,
    matchKind: row.matchKind,
    gap: row.gapCents === null ? null : toMoney(row.gapCents),
    invoice: linked,
    invoiceSettled: isSuggested && invoice !== null && !invoiceIsOpen,
    confirmable,
    decidedAt: row.decidedAt === null ? null : row.decidedAt.toISOString(),
  };
}

@Injectable()
export class BankingService {
  /**
   * Enregistre un import en une seule transaction : la ligne du relevé (toujours, même sans crédit, pour que la
   * fraîcheur avance) puis les crédits. Un crédit déjà connu de l'org (même empreinte) est ignoré par la base.
   */
  async recordImport(orgId: string, input: RecordImportInput): Promise<RecordImportResult> {
    return forOrg(orgId).$transaction(async (tx) => {
      const statement = await tx.bankStatementImport.create({
        data: {
          orgId,
          format: input.format,
          accountLabel: input.accountLabel,
          periodFrom: input.periodFrom === null ? null : toDate(input.periodFrom),
          periodTo: toDate(input.periodTo),
          creditCount: input.credits.length,
          createdById: input.createdById,
        },
        select: { id: true },
      });
      const inserted = await tx.bankTransaction.createMany({
        data: input.credits.map((credit) => ({
          orgId,
          importId: statement.id,
          valueDate: toDate(credit.valueDay),
          amountCents: credit.amountCents,
          currency: credit.currency,
          label: credit.label,
          payerName: credit.payerName,
          bankRef: credit.bankRef,
          fingerprint: credit.fingerprint,
        })),
        skipDuplicates: true,
      });
      return { importId: statement.id, created: inserted.count, duplicates: input.credits.length - inserted.count };
    });
  }

  /**
   * Crédits encore à traiter (UNMATCHED ou SUGGESTED) sous la forme attendue par le rapprocheur. `importId` restreint
   * la sélection aux crédits créés par cet import : un doublon reste rattaché au premier import qui l'a enregistré.
   */
  async listMatchableCredits(orgId: string, importId?: string): Promise<MatchInput[]> {
    const rows = await forOrg(orgId).bankTransaction.findMany({
      where: { orgId, status: { in: OPEN_STATUSES }, ...(importId === undefined ? {} : { importId }) },
      select: { id: true, amountCents: true, currency: true, valueDate: true, label: true },
    });
    return rows.map((row) => ({
      id: row.id,
      amountCents: row.amountCents,
      currency: row.currency,
      valueDay: toDay(row.valueDate),
      label: row.label,
    }));
  }

  /**
   * Enregistre le résultat du rapprocheur : un `updateMany` conditionnel par crédit, qui ne touche jamais un crédit
   * validé ou ignoré entre-temps. SAFE et REVIEW deviennent SUGGESTED, UNMATCHED efface toute proposition.
   */
  async applyMatches(orgId: string, results: ReadonlyMap<string, MatchResult>): Promise<void> {
    const scoped = forOrg(orgId);
    for (const [id, result] of results) {
      const proposal =
        result.kind === "UNMATCHED"
          ? { status: BankTransactionStatus.UNMATCHED, matchKind: null, invoiceId: null, gapCents: null }
          : {
              status: BankTransactionStatus.SUGGESTED,
              matchKind: result.kind === "SAFE" ? BankMatchKind.SAFE : BankMatchKind.REVIEW,
              invoiceId: result.invoiceId,
              gapCents: result.kind === "SAFE" ? null : result.gapCents,
            };
      await scoped.bankTransaction.updateMany({
        where: { id, orgId, status: { in: OPEN_STATUSES } },
        data: proposal,
      });
    }
  }

  /** Un crédit de l'org avec sa facture liée, null s'il n'existe pas dans cette org (un id étranger donne null). */
  async getTransaction(orgId: string, id: string): Promise<BankTransactionDto | null> {
    const row = await forOrg(orgId).bankTransaction.findFirst({ where: { id, orgId } });
    if (row === null) return null;
    const invoices = await this.loadInvoices(orgId, [row]);
    return toTransactionDto(row, row.invoiceId === null ? null : (invoices.get(row.invoiceId) ?? null));
  }

  /**
   * Passe un crédit encore ouvert à CONFIRMED avec sa facture et l'auteur de la décision. Conditionnel sur le statut :
   * faux si le crédit a été validé ou ignoré entre-temps.
   */
  async markConfirmed(orgId: string, id: string, invoiceId: string, userId: string): Promise<boolean> {
    const updated = await forOrg(orgId).bankTransaction.updateMany({
      where: { id, orgId, status: { in: OPEN_STATUSES } },
      data: { status: BankTransactionStatus.CONFIRMED, invoiceId, decidedById: userId, decidedAt: new Date() },
    });
    return updated.count > 0;
  }

  /**
   * Passe un crédit encore ouvert à IGNORED : la proposition (facture, nature, écart) est effacée, l'auteur et la date de
   * la décision sont enregistrés. Conditionnel sur le statut : faux si le crédit est validé, déjà ignoré ou absent.
   * Un ré-import ne le ramène pas : l'empreinte reste en base et le rapprochement ne touche que les crédits ouverts.
   */
  async markIgnored(orgId: string, id: string, userId: string): Promise<boolean> {
    const updated = await forOrg(orgId).bankTransaction.updateMany({
      where: { id, orgId, status: { in: OPEN_STATUSES } },
      data: {
        status: BankTransactionStatus.IGNORED,
        invoiceId: null,
        matchKind: null,
        gapCents: null,
        decidedById: userId,
        decidedAt: new Date(),
      },
    });
    return updated.count > 0;
  }

  /** Fin de période du relevé le plus récent de l'org (YYYY-MM-DD), null sans import. */
  async statementUpTo(orgId: string): Promise<string | null> {
    const latest = await forOrg(orgId).bankStatementImport.aggregate({ where: { orgId }, _max: { periodTo: true } });
    return latest._max.periodTo === null ? null : toDay(latest._max.periodTo);
  }

  /** Page de crédits, les plus récents d'abord. Sans filtre : les crédits à traiter (UNMATCHED et SUGGESTED). */
  async listTransactions(orgId: string, options: ListTransactionsOptions): Promise<BankTransactionListDto> {
    const scoped = forOrg(orgId);
    const where = { orgId, status: { in: options.status ? [options.status] : OPEN_STATUSES } };
    const [rows, total, statementUpTo] = await Promise.all([
      scoped.bankTransaction.findMany({
        where,
        orderBy: [{ valueDate: "desc" }, { id: "asc" }],
        skip: (options.page - 1) * BANK_TRANSACTIONS_PAGE_SIZE,
        take: BANK_TRANSACTIONS_PAGE_SIZE,
      }),
      scoped.bankTransaction.count({ where }),
      this.statementUpTo(orgId),
    ]);
    const invoices = await this.loadInvoices(orgId, rows);
    return {
      items: rows.map((row) => toTransactionDto(row, row.invoiceId === null ? null : (invoices.get(row.invoiceId) ?? null))),
      total,
      page: options.page,
      pageSize: BANK_TRANSACTIONS_PAGE_SIZE,
      statementUpTo,
    };
  }

  // Les factures liées sont relues dans l'org : un id étranger ne produit jamais de facture affichée.
  private async loadInvoices(
    orgId: string,
    rows: readonly { invoiceId: string | null }[],
  ): Promise<Map<string, LinkedInvoiceRow>> {
    const ids = [...new Set(rows.flatMap((row) => (row.invoiceId === null ? [] : [row.invoiceId])))];
    if (ids.length === 0) return new Map();
    const invoices = await forOrg(orgId).invoice.findMany({
      where: { orgId, id: { in: ids } },
      select: {
        id: true,
        invoiceNumber: true,
        status: true,
        issuedAt: true,
        ttcTotal: true,
        currency: true,
        clientOrg: { select: { name: true } },
      },
    });
    return new Map(invoices.map((invoice) => [invoice.id, invoice]));
  }
}
