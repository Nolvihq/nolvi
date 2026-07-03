import { Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from "class-validator";
import {
  INVOICE_SOURCE_VALUES,
  type CreateInvoiceInput,
  type InvoiceLineInput,
  type InvoiceSource,
} from "@kessel/shared";

// DTO boundary serveur (T-02-21/24) — dérive du contrat @kessel/shared CreateInvoiceInput.
// Validé par le ValidationPipe global (whitelist+transform) : tout champ hors DTO est STRIPPÉ, donc
// invoiceNumber/status/totaux (calculés serveur, INV-05/06) ne peuvent JAMAIS être fournis par le client.
//
// Montants (quantity/unitPrice) en STRING numérique (Decimal-boundary, Pitfall 2 — jamais Number).
// vatRate est un NOMBRE (ex. 0.20) consommé par computeVatTotals à l'émission.

// Ligne libre fournie à la création/édition (sourceType whitelisté @IsIn).
export class InvoiceLineInputDto implements InvoiceLineInput {
  @IsIn(INVOICE_SOURCE_VALUES)
  sourceType!: InvoiceSource;

  @IsOptional()
  @IsUUID()
  timeEntryId?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  description!: string;

  @IsNumberString()
  quantity!: string;

  @IsNumberString()
  unitPrice!: string;

  @IsNumber()
  vatRate!: number;

  @IsInt()
  position!: number;
}

export class CreateInvoiceDto implements CreateInvoiceInput {
  @IsOptional()
  @IsUUID()
  projectId?: string | null;

  @IsOptional()
  @IsUUID()
  clientOrgId?: string | null;

  @IsOptional()
  @IsISO8601()
  dueDate?: string | null;

  @IsOptional()
  @IsBoolean()
  budgetLines?: boolean;

  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  timeEntryIds?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InvoiceLineInputDto)
  freeLines?: InvoiceLineInputDto[];
}
