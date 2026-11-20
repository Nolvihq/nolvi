import { IsBoolean } from "class-validator";

// DTO PATCH /api/orgs/me/ai : seul réglage modifiable, `enabled` obligatoire et strictement booléen.
export class UpdateOrgAiDto {
  @IsBoolean()
  enabled!: boolean;
}
