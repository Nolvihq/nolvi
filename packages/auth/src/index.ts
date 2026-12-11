// @nolvi/auth — SEUL point d'export public du domaine auth (FOUND-05).
//
// Better Auth est la SOURCE CANONIQUE de l'identité organisation (plugin organization :
// tables organization/member/role + activeOrganizationId en session). Le model Prisma
// Organization mappe cette table (Plan 02) ; forOrg filtre sur le MÊME id (Plan 03).
export { auth, type Auth, closeAuthPool } from "./auth";
export { runBetterAuthMigrations } from "./migrate";
export { grandfatherExistingUsers, GRANDFATHER_MARKER } from "./grandfather";
export { armInstallCode, consumeInstallCode, isInstallCodeArmed } from "./install-code";
export { ensureUserOrganization } from "./ensure-organization";
export { setAuthMailer, isAuthMailerRegistered, type AuthMailHandlers } from "./mail-bridge";
export { describeError, formatLoggedError } from "./describe-error";
export { createAltchaChallenge, altchaSecretFromEnv } from "./captcha";
export { oauthPlugins, mcpResourceUrl, oauthIssuerUrl } from "./oauth";
export { guardOAuthRegistration, isAllowedRedirectUri } from "./guard-oauth-registration";
export { ssoRedirectUri } from "./sso";
