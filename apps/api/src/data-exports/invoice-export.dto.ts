import { IsBoolean, IsOptional, IsString } from "class-validator";

// PATCH /api/orgs/me/invoice-export : `enabled` obligatoire et strictement booléen.
export class UpdateInvoiceExportDto {
  @IsBoolean()
  enabled!: boolean;
}

// POST /api/orgs/me/invoice-exports : le format et la fenêtre des 12 mois sont contrôlés par le service
// (400 PERIOD_INVALID avec son code) ; ici seulement la forme (le ValidationPipe retire les clés non décorées).
export class RerunInvoiceExportDto {
  @IsOptional()
  @IsString()
  period?: string;
}
