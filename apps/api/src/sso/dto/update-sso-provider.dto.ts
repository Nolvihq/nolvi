import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";
import { SSO_JIT_ROLES, SSO_MAX_DOMAINS, type SsoJitRole, type UpdateSsoProviderInput } from "@nolvi/shared";

// DTO PATCH /api/orgs/me/sso (SSO-01). Tout champ est facultatif : un champ absent garde sa valeur stockée.
// L'émetteur et l'identifiant du fournisseur n'y figurent volontairement pas : ils sont figés à la création. Le plugin
// garde les anciens points d'accès quand seul l'émetteur change, donc un émetteur modifié continuerait à connecter les
// utilisateurs chez l'ancien fournisseur sous une nouvelle étiquette. Le ValidationPipe global (whitelist) retire
// ces deux champs d'un corps qui les porterait ; pour en changer, il faut supprimer puis recréer le fournisseur.
const MAX_CLIENT_ID_LENGTH = 255;
const MAX_CLIENT_SECRET_LENGTH = 1024;

export class UpdateSsoProviderDto implements UpdateSsoProviderInput {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_CLIENT_ID_LENGTH)
  clientId?: string;

  // Un secret vide est refusé (400) : il n'efface jamais le secret stocké (D6).
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_CLIENT_SECRET_LENGTH)
  clientSecret?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SSO_MAX_DOMAINS)
  @IsString({ each: true })
  domains?: string[];

  @IsOptional()
  @IsBoolean()
  jitEnabled?: boolean;

  @IsOptional()
  @IsIn(SSO_JIT_ROLES)
  jitRole?: SsoJitRole;

  @IsOptional()
  @IsBoolean()
  trustIdpEmail?: boolean;
}
