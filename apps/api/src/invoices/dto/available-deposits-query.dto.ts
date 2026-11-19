import { IsUUID } from "class-validator";

// Query de GET /api/invoices/available-deposits (D-09, T-3-26) : projectId obligatoire. Le projet est ensuite lu
// sous forOrg : un projet d'une autre organisation donne une liste vide.
export class AvailableDepositsQueryDto {
  @IsUUID()
  projectId!: string;
}
