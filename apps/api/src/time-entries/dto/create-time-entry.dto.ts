import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import type { TimeEntryInput } from "@kessel/shared";

// Borne haute de durationMinutes = 1 journée (24h). Empêche un input non borné (T-01-10, tampering).
const MAX_MINUTES_PER_DAY = 1440;

// DTO boundary serveur (T-01-10) — dérive du contrat @kessel/shared TimeEntryInput.
// Validé par le ValidationPipe global (whitelist+transform) : tout champ hors DTO est STRIPPÉ.
// hourlyRate est VOLONTAIREMENT absent (T-01-11) : le taux est un snapshot serveur figé à la création
// (Project.hourlyRate), le client ne peut jamais le fournir. `implements TimeEntryInput` aligne le
// DTO champ-à-champ sur le contrat partagé (anti-drift front/back).
export class CreateTimeEntryDto implements TimeEntryInput {
  @IsUUID()
  projectId!: string;

  @IsOptional()
  @IsUUID()
  taskId?: string | null;

  @IsDateString()
  date!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_MINUTES_PER_DAY)
  durationMinutes!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  description!: string;

  @IsOptional()
  @IsBoolean()
  billable?: boolean;
}
