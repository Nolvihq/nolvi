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
  ArrayMaxSize,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import {
  INVOICE_SOURCE_VALUES,
  type CreateInvoiceInput,
  type DepositRef,
  type InvoiceLineInput,
  type InvoiceSource,
} from "@kessel/shared";

// DTO boundary serveur (T-02-21/24) — dérive du contrat @kessel/shared CreateInvoiceInput.
// Validé par le ValidationPipe global (whitelist+transform) : tout champ hors DTO est STRIPPÉ, donc
// invoiceNumber/status/totaux (calculés serveur, INV-05/06) ne peuvent JAMAIS être fournis par le client.
//
// Montants (quantity/unitPrice) en STRING numérique (Decimal-boundary, Pitfall 2 — jamais Number).
// vatRate est un NOMBRE (ex. 0.20) consommé par computeVatTotals à l'émission.

const VAT_RATE_MIN = 0;
const VAT_RATE_MAX = 1;
// Entier ou décimal positif ; le lookahead refuse toute valeur nulle (0, 0.0000) ; pas de signe.
const QUANTITY_PATTERN = /^(?!0+(\.0+)?$)\d+(\.\d{1,4})?$/;
// T-3-20 : borne de la sélection d'acomptes, avant toute lecture en base (le service en pose une plus stricte).
export const DEPOSIT_REFS_MAX = 100;
const DEPOSIT_REF_KINDS = ["INVOICE", "PAYMENT"] as const;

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

  // CR-05 : quantité strictement positive (rejette 0, 0.00 et les négatifs), 4 décimales max.
  @IsNumberString()
  @Matches(QUANTITY_PATTERN)
  quantity!: string;

  @IsNumberString()
  unitPrice!: string;

  // CR-05 : taux en fraction (0.20 = 20 %). Hors [0, 1] un taux figé sur une facture émise est faux.
  @IsNumber()
  @Min(VAT_RATE_MIN)
  @Max(VAT_RATE_MAX)
  vatRate!: number;

  @IsInt()
  position!: number;
}

// Acompte à reprendre sur une facture finale (D-09) : facture d'acompte ou paiement v1.1 sans facture.
export class DepositRefDto implements DepositRef {
  @IsIn(DEPOSIT_REF_KINDS)
  kind!: DepositRef["kind"];

  @IsUUID()
  id!: string;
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

  // Sans ce champ, le ValidationPipe en whitelist retirerait la sélection d'acomptes.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DEPOSIT_REFS_MAX)
  @ValidateNested({ each: true })
  @Type(() => DepositRefDto)
  depositRefs?: DepositRefDto[];
}
