import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

// Borne haute de durationMinutes = 1 journée (24h) — même garde que le DTO de création (T-01-10).
const MAX_MINUTES_PER_DAY = 1440;

// DTO de mise à jour partielle d'une saisie de temps. TOUS les champs sont optionnels.
// status (workflow d'approbation) et hourlyRate (snapshot figé, T-01-11) sont VOLONTAIREMENT absents :
// le status se change via les endpoints dédiés submit/approve/reject, le taux ne change jamais.
export class UpdateTimeEntryDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_MINUTES_PER_DAY)
  durationMinutes?: number;

  @IsOptional()
  @IsBoolean()
  billable?: boolean;

  @IsOptional()
  @IsDateString()
  date?: string;
}
