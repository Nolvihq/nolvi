import { IsNumber, IsPositive, Max, Min, ValidateIf } from "class-validator";
import { MAX_WEEKLY_CAPACITY_HOURS, type MemberProfileInput } from "@kessel/shared";

const MAX_COST_RATE_PER_HOUR = 10000;
const MAX_DECIMAL_PLACES = 2;

// PUT = remplacement complet : weeklyCapacityHours et costRate sont tous deux requis (costRate: null
// efface le coût). Champs hors DTO strippés par le ValidationPipe global (whitelist).
export class UpdateMemberProfileDto implements MemberProfileInput {
  @IsNumber({ maxDecimalPlaces: MAX_DECIMAL_PLACES })
  @IsPositive()
  @Max(MAX_WEEKLY_CAPACITY_HOURS)
  weeklyCapacityHours!: number;

  @ValidateIf((o: UpdateMemberProfileDto) => o.costRate !== null)
  @IsNumber({ maxDecimalPlaces: MAX_DECIMAL_PLACES })
  @Min(0)
  @Max(MAX_COST_RATE_PER_HOUR)
  costRate!: number | null;
}
