import { IsOptional, Matches } from "class-validator";

const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Format seul : les règles de plage (inversée, partielle, > 12 mois) vivent dans parseWindow (D-17).
export class ProfitabilityWindowQuery {
  @IsOptional()
  @Matches(YMD_PATTERN)
  from?: string;

  @IsOptional()
  @Matches(YMD_PATTERN)
  to?: string;
}
