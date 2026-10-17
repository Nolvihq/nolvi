import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";
import { TIME_ENTRY_STATUS_VALUES, type TimeEntryStatus } from "@kessel/shared";

const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_USER_ID_LENGTH = 64;

// Format seul : les règles de plage (inversée, partielle, > 12 mois) vivent dans validateWindow.
export class ListTimeEntriesQuery {
  @IsOptional()
  @Matches(YMD_PATTERN)
  from?: string;

  @IsOptional()
  @Matches(YMD_PATTERN)
  to?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_USER_ID_LENGTH)
  userId?: string;

  @IsOptional()
  @IsUUID()
  projectId?: string;

  @IsOptional()
  @IsIn(TIME_ENTRY_STATUS_VALUES)
  status?: TimeEntryStatus;
}
