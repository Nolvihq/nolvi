import { IsBoolean, IsNotEmpty, IsString, MaxLength } from "class-validator";

const MAX_QUERY_LENGTH = 4000;

// Corps de POST /api/mcp/consent. `query` est la requête de /consent, signée par le plugin OAuth : le service
// ne s'y fie qu'après la vérification de la signature par le plugin. `readOnly` n'est qu'une demande de restriction.
export class McpConsentDecisionDto {
  @IsBoolean()
  accept!: boolean;

  @IsBoolean()
  readOnly!: boolean;

  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_QUERY_LENGTH)
  query!: string;
}
