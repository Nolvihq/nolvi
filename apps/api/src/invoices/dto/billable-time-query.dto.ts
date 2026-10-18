import { IsOptional, IsUUID, Matches } from "class-validator";

const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Query de GET /api/invoices/billable-time (INVUI-01, T-6-18) : projectId obligatoire, fenêtre de dates
// optionnelle (YYYY-MM-DD, bornes incluses). Valeurs ensuite liées en paramètres SQL, jamais concaténées.
export class BillableTimeQueryDto {
  @IsUUID()
  projectId!: string;

  @IsOptional()
  @Matches(YMD_PATTERN)
  from?: string;

  @IsOptional()
  @Matches(YMD_PATTERN)
  to?: string;
}
