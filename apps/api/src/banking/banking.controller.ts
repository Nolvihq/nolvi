import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { IncomingMessage } from "node:http";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@nolvi/auth";
import { BankingService } from "@nolvi/banking";
import {
  BANK_FILE_EXTENSIONS,
  BANK_FILE_MAX_BYTES,
  BANK_IMPORT_THROTTLE_LIMIT,
  BANK_IMPORT_THROTTLE_TTL_MS,
  BankTransactionStatus,
  type BankConfirmBatchResultDto,
  type BankImportResultDto,
  type BankTransactionDto,
  type BankTransactionListDto,
} from "@nolvi/shared";
import { isUUID } from "class-validator";
import { localeFromRequest } from "../i18n/locale";
import { getMemberRole } from "../rbac/member-role";
import { requireOrg } from "../shared/require-org";
import { BankingImportService } from "./banking-import.service";
import { BankingReconcileService } from "./banking-reconcile.service";
import { ConfirmBatchDto } from "./dto/confirm-batch.dto";
import { ConfirmTransactionDto } from "./dto/confirm-transaction.dto";

// Fichier reçu par multer (mémoire). Type local : `Express.Multer.File` n'est pas résolu par tsc dans ce dépôt.
export interface UploadedBankFile {
  buffer: Buffer;
  originalname: string;
  size: number;
}

const FIRST_PAGE = 1;
const VIEWER_ROLE = "viewer";

/**
 * Filtre multer : l'extension décide, jamais le type MIME (les navigateurs sous Windows envoient
 * `application/vnd.ms-excel` ou `application/octet-stream` pour un CSV). Le vrai format se lit dans le contenu.
 */
export function bankFileFilter(
  _req: unknown,
  file: { originalname: string },
  callback: (error: Error | null, acceptFile: boolean) => void,
): void {
  const name = file.originalname.toLowerCase();
  callback(null, BANK_FILE_EXTENSIONS.some((extension) => name.endsWith(extension)));
}

// /api/banking (v1.4 phase 5) : rapprochement bancaire, derrière l'AuthGuard global, préfixe "api/".
// Import et validation : owner seulement. Lecture : tout membre sauf viewer (le RolesGuard laisse passer un viewer
// en GET, d'où la vérification explicite). Aucune surface API v1 : le rapprochement n'y est pas exposé. Les outils MCP ne
// lisent que l'état bancaire d'une facture (relevé pris en compte, virement en attente), jamais les crédits.
@Controller("api/banking")
export class BankingController {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(BankingService) private readonly banking: BankingService,
    @Inject(BankingImportService) private readonly importService: BankingImportService,
    @Inject(BankingReconcileService) private readonly reconcile: BankingReconcileService,
  ) {}

  // BANK-01/02 : import d'un relevé. L'owner seul (T-05-01), 10 imports par minute (T-05-04), 5 Mo en mémoire.
  @Post("imports")
  @OrgRoles(["owner"])
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: BANK_IMPORT_THROTTLE_LIMIT, ttl: BANK_IMPORT_THROTTLE_TTL_MS } })
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: BANK_FILE_MAX_BYTES }, fileFilter: bankFileFilter }))
  async importStatement(
    @Session() session: UserSession<typeof auth>,
    @UploadedFile() file?: UploadedBankFile,
  ): Promise<BankImportResultDto> {
    const orgId = requireOrg(session);
    // fileFilter qui refuse un fichier laisse `file` indéfini : sans ce garde-fou, `file.buffer` lèverait un 500.
    if (!file) {
      throw new BadRequestException({
        message: "Fichier manquant ou format non pris en charge.",
        i18nKey: "banking.upload.no_file",
      });
    }
    return this.importService.importStatement(orgId, session.user.id, file.buffer);
  }

  // BANK-06 : liste des crédits. Un viewer n'y accède pas (T-05-02).
  @Get("transactions")
  async listTransactions(
    @Session() session: UserSession<typeof auth>,
    @Query("page") page?: string,
    @Query("status") status?: string,
  ): Promise<BankTransactionListDto> {
    const orgId = requireOrg(session);
    await this.assertNotViewer(orgId, session.user.id);
    return this.banking.listTransactions(orgId, {
      page: this.parsePage(page),
      status: this.parseStatus(status),
    });
  }

  // BANK-04 : validation en un clic des correspondances sûres. Déclarée avant les routes `transactions/:id/...` pour que
  // `confirm-batch` ne soit jamais lu comme un id. Owner seul (T-05-36) ; le lot est borné par le DTO (T-05-41).
  @Post("transactions/confirm-batch")
  @OrgRoles(["owner"])
  @HttpCode(200)
  async confirmBatch(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: ConfirmBatchDto,
    @Req() req: IncomingMessage,
  ): Promise<BankConfirmBatchResultDto> {
    const orgId = requireOrg(session);
    return this.reconcile.confirmBatch(orgId, session.user.id, dto.ids, localeFromRequest(req));
  }

  // BANK-04 : validation d'un crédit rapproché. Owner seul (T-05-01) : marquer une facture payée est irréversible.
  @Post("transactions/:id/confirm")
  @OrgRoles(["owner"])
  @HttpCode(200)
  async confirmTransaction(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
    @Body() dto: ConfirmTransactionDto,
  ): Promise<BankTransactionDto> {
    const orgId = requireOrg(session);
    this.assertTransactionId(id);
    return this.reconcile.confirm(orgId, session.user.id, id, dto.invoiceId);
  }

  // BANK-04 : ignorer un crédit (non rapproché ou proposé). Owner seul : la décision est tracée et définitive.
  @Post("transactions/:id/ignore")
  @OrgRoles(["owner"])
  @HttpCode(200)
  async ignoreTransaction(
    @Session() session: UserSession<typeof auth>,
    @Param("id") id: string,
  ): Promise<BankTransactionDto> {
    const orgId = requireOrg(session);
    this.assertTransactionId(id);
    return this.reconcile.ignore(orgId, session.user.id, id);
  }

  // Id non UUID -> 404 sans requête (Prisma lèverait sinon).
  private assertTransactionId(id: string): void {
    if (!isUUID(id)) {
      throw new NotFoundException({
        message: "Transaction bancaire introuvable.",
        i18nKey: "banking.transactions.not_found",
      });
    }
  }

  // Le RolesGuard ne bloque le viewer que sur les écritures : la lecture du rapprochement l'exclut ici (fail-closed :
  // un rôle introuvable est refusé comme un viewer).
  private async assertNotViewer(orgId: string, userId: string): Promise<void> {
    const role = await getMemberRole(orgId, userId);
    if (role === null || role === VIEWER_ROLE) {
      throw new ForbiddenException({
        message: "Votre rôle ne permet pas de consulter le rapprochement bancaire.",
        i18nKey: "banking.read.forbidden",
      });
    }
  }

  private parsePage(raw: string | undefined): number {
    if (raw === undefined) return FIRST_PAGE;
    if (!/^\d+$/.test(raw) || Number(raw) < FIRST_PAGE || !Number.isSafeInteger(Number(raw))) {
      throw this.invalidQuery();
    }
    return Number(raw);
  }

  private parseStatus(raw: string | undefined): BankTransactionStatus | undefined {
    if (raw === undefined) return undefined;
    const known = Object.values(BankTransactionStatus) as string[];
    if (!known.includes(raw)) throw this.invalidQuery();
    return raw as BankTransactionStatus;
  }

  private invalidQuery(): BadRequestException {
    return new BadRequestException({
      message: "Paramètres de recherche invalides.",
      i18nKey: "banking.transactions.invalid_query",
    });
  }
}
