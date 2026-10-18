import {
  IsBoolean,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Matches,
  MaxLength,
  Min,
} from "class-validator";

// Borne haute de durationMinutes = 1 journée (24h) — même garde que le DTO de création (T-01-10).
// WR-09 : date calendaire stricte. Une ISO avec heure/fuseau serait tronquée en UTC par la colonne
// @db.Date (décalage de jour). Pas de borne d'années : le format 4 chiffres suffit ici.
const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const MAX_MINUTES_PER_DAY = 1440;

// DTO de mise à jour partielle d'une saisie de temps. TOUS les champs sont optionnels.
// status (workflow d'approbation) et hourlyRate (snapshot figé, T-01-11) sont VOLONTAIREMENT absents :
// le status se change via les endpoints dédiés submit/approve/reject, le taux ne change jamais.
export class UpdateTimeEntryDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_MINUTES_PER_DAY)
  durationMinutes?: number;

  @IsOptional()
  @IsBoolean()
  billable?: boolean;

  @IsOptional()
  @Matches(YMD_PATTERN)
  @IsISO8601({ strict: true })
  date?: string;
}
