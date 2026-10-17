import { Matches } from "class-validator";
import type { SubmitWeekInput } from "@kessel/shared";

const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class SubmitWeekDto implements SubmitWeekInput {
  @Matches(YMD_PATTERN)
  from!: string;

  @Matches(YMD_PATTERN)
  to!: string;
}
