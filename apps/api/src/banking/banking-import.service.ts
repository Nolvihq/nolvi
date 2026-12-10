import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  BankParseError,
  BankingService,
  fingerprintCredits,
  matchCredits,
  parseStatement,
  type MatchResult,
  type OpenInvoice,
} from "@nolvi/banking";
import { forOrg } from "@nolvi/db";
import { parisToday, toCents, type BankImportResultDto } from "@nolvi/shared";
import { toBankParseHttpError } from "./bank-parse-errors";

/**
 * Factures candidates au rapprochement : émises (ISSUED), de type facture (jamais un avoir), numérotées, TTC strictement
 * positif et sans avoir qui les corrige. Lues par Prisma `forOrg` : les horodatages reviennent en UTC, et le jour
 * d'émission est calculé à l'heure de Paris. Une facture d'acompte naît PAYÉE, elle n'est donc jamais candidate.
 */
export async function loadOpenInvoices(orgId: string): Promise<OpenInvoice[]> {
  const rows = await forOrg(orgId).invoice.findMany({
    where: {
      orgId,
      status: "ISSUED",
      docType: "INVOICE",
      invoiceNumber: { not: null },
      issuedAt: { not: null },
      ttcTotal: { gt: 0 },
      creditNotes: { none: {} },
    },
    select: { id: true, invoiceNumber: true, ttcTotal: true, currency: true, issuedAt: true },
  });
  return rows.flatMap((row) =>
    row.invoiceNumber === null || row.ttcTotal === null || row.issuedAt === null
      ? []
      : [
          {
            id: row.id,
            invoiceNumber: row.invoiceNumber,
            ttcCents: toCents(row.ttcTotal.toString()),
            currency: row.currency,
            issuedDay: parisToday(row.issuedAt),
          },
        ],
  );
}

const countKind = (results: ReadonlyMap<string, MatchResult>, kind: MatchResult["kind"]): number =>
  [...results.values()].filter((result) => result.kind === kind).length;

// Import d'un relevé : lecture du fichier (tout ou rien), empreintes, enregistrement des crédits.
// Un fichier illisible ne laisse aucune ligne écrite. Journaux : identifiants de l'org et de l'import et compteurs
// seulement, jamais un libellé, un nom de payeur ni un compte.
@Injectable()
export class BankingImportService {
  private readonly logger = new Logger(BankingImportService.name);

  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(BankingService) private readonly banking: BankingService) {}

  async importStatement(orgId: string, userId: string, buffer: Buffer): Promise<BankImportResultDto> {
    const statement = this.read(buffer);
    // La fin de période d'un relevé ne peut pas être dans le futur : la fraîcheur affichée au propriétaire en dépend.
    const today = parisToday(new Date());
    const periodTo = statement.periodTo > today ? today : statement.periodTo;
    // Un relevé entièrement futur ramène la fin à aujourd'hui : le début ne peut pas la dépasser.
    const periodFrom =
      statement.periodFrom !== null && statement.periodFrom > periodTo ? periodTo : statement.periodFrom;

    const recorded = await this.banking.recordImport(orgId, {
      format: statement.format,
      accountLabel: statement.accountLabel,
      periodFrom,
      periodTo,
      credits: fingerprintCredits(statement.credits),
      createdById: userId,
    });

    // À chaque import, tous les crédits ouverts de l'org sont rapprochés de nouveau (CONTEXT « à chaque import ») :
    // un virement arrivé avant sa facture trouve sa proposition, une proposition dont la facture a été payée entre-temps
    // retombe, et deux virements pour une même facture, même venus de deux imports, passent à vérifier. L'ensemble est
    // décidé en un seul appel pour que les doubles paiements soient vus. Un crédit validé ou ignoré n'est jamais relu :
    // il a quitté UNMATCHED et SUGGESTED.
    const [openCredits, createdCredits, invoices] = await Promise.all([
      this.banking.listMatchableCredits(orgId),
      this.banking.listMatchableCredits(orgId, recorded.importId),
      loadOpenInvoices(orgId),
    ]);
    const results = matchCredits(openCredits, invoices);
    await this.banking.applyMatches(orgId, results);
    // Les compteurs ne portent que sur les crédits créés par cet import.
    const ownResults = new Map(
      createdCredits.flatMap((credit) => {
        const result = results.get(credit.id);
        return result === undefined ? [] : [[credit.id, result] as const];
      }),
    );

    this.logger.log(
      `Relevé importé org=${orgId} import=${recorded.importId} crédits=${statement.credits.length} créés=${recorded.created} doublons=${recorded.duplicates} sûrs=${countKind(ownResults, "SAFE")} ouverts=${openCredits.length}`,
    );
    return {
      importId: recorded.importId,
      format: statement.format,
      accountLabel: statement.accountLabel,
      periodTo,
      parsedCredits: statement.credits.length,
      created: recorded.created,
      duplicates: recorded.duplicates,
      skippedNonCredit: statement.skippedNonCredit,
      safe: countKind(ownResults, "SAFE"),
      review: countKind(ownResults, "REVIEW"),
      unmatched: countKind(ownResults, "UNMATCHED"),
    };
  }

  private read(buffer: Buffer): ReturnType<typeof parseStatement> {
    try {
      return parseStatement(buffer);
    } catch (error) {
      if (error instanceof BankParseError) throw toBankParseHttpError(error);
      throw error;
    }
  }
}
