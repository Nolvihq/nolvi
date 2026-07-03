import { Type } from "class-transformer";
import { IsArray, IsISO8601, IsOptional, IsUUID, ValidateNested } from "class-validator";
import { InvoiceLineInputDto } from "./create-invoice.dto";

// DTO d'édition d'une facture DRAFT (INV-05). Sous-ensemble patchable : dueDate, clientOrgId, freeLines.
// Les champs légaux (invoiceNumber/status/snapshots/totaux) restent figés à l'émission et hors DTO
// (whitelist ValidationPipe -> strippés). freeLines remplace intégralement les lignes FREE existantes
// (les lignes BUDGET/TIME dérivées serveur sont préservées côté service).
export class UpdateInvoiceDto {
  @IsOptional()
  @IsISO8601()
  dueDate?: string | null;

  @IsOptional()
  @IsUUID()
  clientOrgId?: string | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InvoiceLineInputDto)
  freeLines?: InvoiceLineInputDto[];
}
