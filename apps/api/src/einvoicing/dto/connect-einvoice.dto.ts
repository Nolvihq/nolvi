import { IsNotEmpty, IsString, MaxLength } from "class-validator";
import type { ConnectEInvoiceInput } from "@kessel/shared";

const CLIENT_ID_MAX_LENGTH = 200;
const CLIENT_SECRET_MAX_LENGTH = 500;

// DTO PUT /api/einvoicing/connection : seuls champs qui portent un secret, en écriture seule (D-05).
// Le ValidationPipe global (whitelist) retire tout autre champ.
//
// Messages = CLÉS STATIQUES du catalogue API (api.einvoicing.connection_validation.*), traduites par le pipe i18n dans
// la langue de la requête. Volontairement sans i18nValidationMessage : ce dernier recopie la valeur soumise dans le
// message (`key|{"value":...}`), ce qui renverrait le secret client (T-06-512). Aucune valeur ne doit sortir : les
// entrées du catalogue sont des phrases fixes, sans {value}.
const KEY_PREFIX = "api.einvoicing.connection_validation";

export class ConnectEInvoiceDto implements ConnectEInvoiceInput {
  @IsString({ message: `${KEY_PREFIX}.client_id_string` })
  @IsNotEmpty({ message: `${KEY_PREFIX}.client_id_empty` })
  @MaxLength(CLIENT_ID_MAX_LENGTH, { message: `${KEY_PREFIX}.client_id_max` })
  clientId!: string;

  @IsString({ message: `${KEY_PREFIX}.client_secret_string` })
  @IsNotEmpty({ message: `${KEY_PREFIX}.client_secret_empty` })
  @MaxLength(CLIENT_SECRET_MAX_LENGTH, { message: `${KEY_PREFIX}.client_secret_max` })
  clientSecret!: string;
}
