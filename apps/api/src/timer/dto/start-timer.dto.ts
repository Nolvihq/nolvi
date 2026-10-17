import { IsBoolean, IsOptional, IsString, IsUUID, MaxLength } from "class-validator";
import type { StartTimerInput } from "@kessel/shared";

// DTO boundary serveur (T-05-33) — dérive du contrat @kessel/shared StartTimerInput.
// Validé par le ValidationPipe global (whitelist+transform) : tout champ hors DTO est STRIPPÉ
// (userId/orgId ne peuvent jamais venir du corps). Projet requis ; tâche, description, billable optionnels.
export class StartTimerDto implements StartTimerInput {
  @IsUUID()
  projectId!: string;

  @IsOptional()
  @IsUUID()
  taskId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @IsBoolean()
  billable?: boolean;
}
