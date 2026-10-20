import { IsBoolean, IsIn, IsOptional } from "class-validator";

// Corps optionnel de POST /api/portal/issue/:contactId (D-06.4).
// Sans `sendEmail`, le comportement v1.x est inchangé : seul le lien est renvoyé pour copier-coller.
export class IssuePortalAccessDto {
  @IsOptional()
  @IsBoolean()
  sendEmail?: boolean;

  @IsOptional()
  @IsIn(["fr", "en"])
  locale?: "fr" | "en";
}
