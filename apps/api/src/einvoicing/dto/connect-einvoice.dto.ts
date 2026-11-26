import { IsNotEmpty, IsString, MaxLength } from "class-validator";
import { i18nValidationMessage } from "nestjs-i18n";
import type { ConnectEInvoiceInput } from "@kessel/shared";

const CLIENT_ID_MAX_LENGTH = 200;
const CLIENT_SECRET_MAX_LENGTH = 500;

// DTO PUT /api/einvoicing/connection : seuls champs qui portent un secret, en écriture seule (D-05).
// Le ValidationPipe global (whitelist) retire tout autre champ.
export class ConnectEInvoiceDto implements ConnectEInvoiceInput {
  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  @IsNotEmpty({ message: i18nValidationMessage("common.validation.IS_NOT_EMPTY") })
  @MaxLength(CLIENT_ID_MAX_LENGTH, { message: i18nValidationMessage("common.validation.MAX_LENGTH") })
  clientId!: string;

  @IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })
  @IsNotEmpty({ message: i18nValidationMessage("common.validation.IS_NOT_EMPTY") })
  @MaxLength(CLIENT_SECRET_MAX_LENGTH, { message: i18nValidationMessage("common.validation.MAX_LENGTH") })
  clientSecret!: string;
}
