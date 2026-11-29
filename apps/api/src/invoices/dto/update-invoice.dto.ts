import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsISO31661Alpha2,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import { MAX_DEPOSIT_REFS, type DeliveryAddress, type InvoiceLineVatRateInput, type OperationCategory } from "@kessel/shared";
import { DepositRefDto, InvoiceLineInputDto } from "./create-invoice.dto";

// D-15 : longueur max du numéro d'engagement Chorus Pro.
export const INVOICE_COMMITMENT_MAX_LENGTH = 100;
// Refuse les caractères de contrôle C0, DEL et les non-caractères U+FFFE / U+FFFF, que le validateur XmlText de
// Factur-X (services/facturx/app/models.py, _XML_INVALID_CHARS) rejette : une valeur acceptée ici ferait échouer
// définitivement le Factur-X (WR-05). Même règle que le code service du client.
// eslint-disable-next-line no-control-regex
const COMMITMENT_NO_CONTROL_CHARS = /^[^\u0000-\u001F\u007F\uFFFE\uFFFF]*$/;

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

const trimString = ({ value }: { value: unknown }): unknown => (typeof value === "string" ? value.trim() : value);

// Adresse de livraison facultative (BG-15, D-12). Le pays est obligatoire (BR-57) et normalisé en majuscules.
export class DeliveryAddressDto implements DeliveryAddress {
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  street!: string;

  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  postalCode!: string;

  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  city!: string;

  @Transform(({ value }) => (typeof value === "string" ? value.trim().toUpperCase() : value))
  @IsISO31661Alpha2()
  country!: string;
}

// DTO d'édition d'une facture DRAFT (INV-05). Sous-ensemble patchable : dueDate, clientOrgId, freeLines,
// lineVatRates, operationCategory, deliveryAddress, depositRefs. Les champs légaux (invoiceNumber/status/snapshots/totaux) restent figés à l'émission et
// hors DTO (whitelist ValidationPipe -> strippés). freeLines remplace intégralement les lignes FREE
// existantes (les lignes BUDGET/TIME dérivées serveur sont préservées côté service) ; lineVatRates ne
// touche que le taux des lignes BUDGET/TIME ; depositRefs remplace la sélection d'acomptes du brouillon
// (les lignes de reprise sont régénérées côté service).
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

  // D-05 : nature de l'opération, modifiable tant que la facture est un brouillon.
  @ValidateIf((_, v) => v !== undefined)
  @IsIn(["GOODS", "SERVICES", "MIXED"])
  operationCategory?: OperationCategory;

  // D-12 : adresse de livraison facultative ; null l'efface (le service l'efface aussi pour SERVICES).
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsObject()
  @ValidateNested()
  @Type(() => DeliveryAddressDto)
  deliveryAddress?: DeliveryAddressDto | null;

  // CR-01 : remplace la sélection d'acomptes du brouillon. Sans ce champ, le ValidationPipe en whitelist le retirerait.
  // Absent = sélection inchangée, [] = effacement ; null est refusé (03 IN-04) : pas d'IsOptional, qui le laisserait passer.
  @ValidateIf((_, v) => v !== undefined)
  @IsArray()
  @ArrayMaxSize(MAX_DEPOSIT_REFS)
  @ValidateNested({ each: true })
  @Type(() => DepositRefDto)
  depositRefs?: DepositRefDto[];

  // D-15 : numéro d'engagement Chorus Pro (optionnel). Trim puis "" -> null (effacement) ; 100 caractères max, sans caractère de contrôle.
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(INVOICE_COMMITMENT_MAX_LENGTH)
  @Matches(COMMITMENT_NO_CONTROL_CHARS, { message: "commitmentNumber ne doit pas contenir de caractère de contrôle" }) // i18n-ignore: message de validation class-validator, non rendu
  commitmentNumber?: string | null;
}
