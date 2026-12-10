import { Inject, Injectable, Logger } from "@nestjs/common";
import { BankParseError, BankingService, fingerprintCredits, parseStatement } from "@nolvi/banking";
import { parisToday, type BankImportResultDto } from "@nolvi/shared";
import { toBankParseHttpError } from "./bank-parse-errors";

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

    const recorded = await this.banking.recordImport(orgId, {
      format: statement.format,
      accountLabel: statement.accountLabel,
      periodFrom: statement.periodFrom,
      periodTo,
      credits: fingerprintCredits(statement.credits),
      createdById: userId,
    });

    this.logger.log(
      `Relevé importé org=${orgId} import=${recorded.importId} crédits=${statement.credits.length} créés=${recorded.created} doublons=${recorded.duplicates}`,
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
      safe: 0,
      review: 0,
      unmatched: recorded.created,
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
