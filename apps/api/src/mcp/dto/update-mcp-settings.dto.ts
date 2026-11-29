import { IsBoolean } from "class-validator";

// DTO PATCH /api/settings/mcp : seul réglage modifiable, `enabled` obligatoire et strictement booléen.
export class UpdateMcpSettingsDto {
  @IsBoolean()
  enabled!: boolean;
}
