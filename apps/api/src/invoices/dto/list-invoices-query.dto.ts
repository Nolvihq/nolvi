import { IsIn, IsOptional, IsUUID } from "class-validator";

// Query de GET /api/invoices : ?overdue=true (relances INV-10) et ?projectId= (section Factures du projet, D-14).
export class ListInvoicesQueryDto {
  @IsOptional()
  @IsIn(["true", "false"])
  overdue?: string;

  @IsOptional()
  @IsUUID()
  projectId?: string;
}
