import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, Matches, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import type { LegalDocument } from "@kessel/shared";

const LEGAL_DOCUMENTS: readonly LegalDocument[] = ["terms", "privacy"];
const MAX_DOCUMENTS = LEGAL_DOCUMENTS.length;
const LEGAL_VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class AcceptedDocumentDto {
  @IsIn(LEGAL_DOCUMENTS)
  document!: LegalDocument;

  @Matches(LEGAL_VERSION_PATTERN)
  version!: string;
}

// Corps de POST /api/me/legal-acceptances (AcceptLegalInput) : un à deux documents, version AAAA-MM-JJ.
export class AcceptLegalDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_DOCUMENTS)
  @ValidateNested({ each: true })
  @Type(() => AcceptedDocumentDto)
  documents!: AcceptedDocumentDto[];
}
