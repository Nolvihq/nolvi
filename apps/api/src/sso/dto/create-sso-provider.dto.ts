import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import {
  SSO_JIT_ROLES,
  SSO_MAX_DOMAINS,
  SSO_PROVIDER_ID_PATTERN,
  type CreateSsoProviderInput,
  type SsoJitRole,
} from "@nolvi/shared";

// DTO POST /api/orgs/me/sso (SSO-01). Pas d'organizationId : l'org vient uniquement de la session (T-02.2-25).
// Le format du domaine et de l'émetteur est vérifié par le service (règles partagées, codes d'erreur stables).
const MAX_ISSUER_LENGTH = 2048;
const MAX_CLIENT_ID_LENGTH = 255;
const MAX_CLIENT_SECRET_LENGTH = 1024;

export class CreateSsoProviderDto implements CreateSsoProviderInput {
  @IsString()
  @Matches(SSO_PROVIDER_ID_PATTERN)
  providerId!: string;

  @IsString()
  @MaxLength(MAX_ISSUER_LENGTH)
  issuer!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_CLIENT_ID_LENGTH)
  clientId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_CLIENT_SECRET_LENGTH)
  clientSecret!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SSO_MAX_DOMAINS)
  @IsString({ each: true })
  domains!: string[];

  @IsBoolean()
  jitEnabled!: boolean;

  @IsIn(SSO_JIT_ROLES)
  jitRole!: SsoJitRole;

  // D10 : facultatif, faux par défaut côté serveur.
  @IsOptional()
  @IsBoolean()
  trustIdpEmail?: boolean;
}
