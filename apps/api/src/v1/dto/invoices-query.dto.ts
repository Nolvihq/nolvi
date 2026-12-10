import { IsIn, IsOptional, IsUUID } from "class-validator";
import { PaginationDto } from "./pagination.dto";

// InvoicesQueryV1Dto (INT-02) : ?projectId=&overdueOnly=&page=&limit= pour GET /api/v1/invoices.
// overdueOnly reste une chaîne "true" | "false" comparée à "true" par le contrôleur, jamais un booléen transformé :
// un @Transform(Boolean) ferait de "false" un true. Toute autre valeur répond 400. projectId doit être un UUID.
export class InvoicesQueryV1Dto extends PaginationDto {
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  overdueOnly?: string;
}
