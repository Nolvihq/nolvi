import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from "class-validator";
import type { InvoiceLineVatRateInput } from "@kessel/shared";
import { InvoiceLineInputDto } from "./create-invoice.dto";

const VAT_RATE_MIN = 0;
const VAT_RATE_MAX = 1;
const VAT_RATE_MAX_DECIMALS = 4;
const LINE_VAT_RATES_MAX = 500;

// D-07 : taux d'une ligne BUDGET/TIME existante. Mêmes bornes que CR-05 : fraction dans [0, 1].
export class InvoiceLineVatRateDto implements InvoiceLineVatRateInput {
  @IsUUID()
  lineId!: string;

  @IsNumber({ maxDecimalPlaces: VAT_RATE_MAX_DECIMALS })
  @Min(VAT_RATE_MIN)
  @Max(VAT_RATE_MAX)
  vatRate!: number;
}

// DTO d'édition d'une facture DRAFT (INV-05). Sous-ensemble patchable : dueDate, clientOrgId, freeLines,
// lineVatRates. Les champs légaux (invoiceNumber/status/snapshots/totaux) restent figés à l'émission et
// hors DTO (whitelist ValidationPipe -> strippés). freeLines remplace intégralement les lignes FREE
// existantes (les lignes BUDGET/TIME dérivées serveur sont préservées côté service) ; lineVatRates ne
// touche que le taux des lignes BUDGET/TIME.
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

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LINE_VAT_RATES_MAX)
  @ValidateNested({ each: true })
  @Type(() => InvoiceLineVatRateDto)
  lineVatRates?: InvoiceLineVatRateDto[];
}
