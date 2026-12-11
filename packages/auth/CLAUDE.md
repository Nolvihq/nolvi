# @nolvi/auth

## Purpose

Identity for Nolvi: Better Auth configuration (email and password, organizations),
sign-up gate (captcha, install code, mail checks), the OAuth provider used by the MCP
assistants, and the helpers `apps/api` needs to boot it. Nx tags: `type:domain`, `scope:auth`.

## Allowed dependencies

- `@nolvi/shared` only (and its own name). The `scope:auth` constraint also tolerates
  `@nolvi/db`, but nothing here imports it today.
- Runtime libraries: `better-auth`, `@better-auth/oauth-provider`, `@better-auth/sso`, `altcha-lib`,
  `mailchecker`, `pg`.
- `@better-auth/sso` 1.7.28 provides the generic OIDC sign-in (SSO, D1 of phase 02.2). Exact version,
  always equal to `better-auth`: bump both together, and keep `apps/api/package.json` on the same value
  (`tests/api-dependency-pins.spec.ts`).

## Entry points

`src/index.ts` exports:

- `auth`, `Auth`, `closeAuthPool`, `runBetterAuthMigrations`.
- `grandfatherExistingUsers`, `armInstallCode`, `consumeInstallCode`, `isInstallCodeArmed`.
- `ensureUserOrganization`, `setAuthMailer`, `isAuthMailerRegistered`, `describeError`, `formatLoggedError`.
- `createAltchaChallenge`, `altchaSecretFromEnv`.
- `oauthPlugins`, `mcpResourceUrl`, `oauthIssuerUrl`, `guardOAuthRegistration`, `isAllowedRedirectUri`.
- `ssoRedirectUri(providerId)`: the redirect URI to declare at the identity provider (`<BETTER_AUTH_URL>/api/auth/sso/callback/<providerId>`).

Not exported from the index (used by `auth.ts` only): the rest of `src/sso.ts` (`ssoPlugin`, `SSO_DISABLED_PATHS`, `resolveSsoUser`, `ssoCallbackProviderId`, `ssoSessionOrganization`, `markSsoUserCreation`, `isSsoUserCreation`).

## Org isolation notes

Better Auth is the canonical source of the organization identity: its
`session.activeOrganizationId` is the `orgId` that `forOrg` receives everywhere else.
Do not invent a second org id space. Mail goes out through the mailer registered with
`setAuthMailer`, so this package never depends on the API's mail module.

## SSO

- `src/sso.ts` configures `@better-auth/sso`: one provider per user (`providersLimit: 1`), no member added
  from the email domain (`organizationProvisioning.disabled`), and the `jitEnabled` and `jitRole` additional
  fields on the `ssoProvider` table.
- The plugin's native management and verification routes are closed by `disabledPaths`
  (`SSO_DISABLED_PATHS`). Management goes through `auth.api.*` called by the owner-only Nest controller:
  `disabledPaths` only applies to the HTTP router, so server-side calls keep working. It is an exact
  match, so the parameterised SAML routes are blocked by a before hook instead.
- SAML stays blocked in the free edition (D7): no SAML configuration is ever accepted.
- Domain verification is on (D9, `domainVerification.enabled`, `tokenPrefix: SSO_DOMAIN_VERIFICATION_PREFIX` from
  `@nolvi/shared`). The plugin refuses `/sign-in/sso` and the callback (401) until `ssoProvider.domainVerified` is
  true, so neither link (D2) nor JIT (D3) happens through an unproven domain. Plugin limit: one token and one
  `domainVerified` flag per provider, not per domain. Every listed domain publishes the same value under
  `_nolvi-sso-<providerId>.<domain>`, and the proof succeeds only when all of them answer. Changing the `domain`
  string resets the flag. The API leaves an unchanged set of domains (reordered or recased) out of the update body,
  so only a domain added or removed needs a new proof. A provider created again gets a new token.
- Defence in depth: `decideSsoResolution` also refuses with `sso_domain_unverified` unless `domainVerified` is exactly
  `true`, so link and JIT stay closed if the plugin option is ever turned off. A row saved before D9 has
  `domainVerified` NULL: it is refused at sign-in start and by the policy, reads as not verified, and the owner
  verifies it through the owner routes like a new provider.
- Verification errors are mapped by the plugin's `body.code` (`mapSsoVerificationError` in `apps/api/src/sso/sso-input.ts`).
  The failed domain is read from the exact 1.7.28 message, pinned by a unit test. The verify route is limited to 10 calls
  per minute.
- The native routes `/sso/request-domain-verification` and `/sso/verify-domain` stay closed. The owner controller
  (`GET /api/orgs/me/sso/domain-verification`, `POST /api/orgs/me/sso/domain-verification/verify`) calls
  `auth.api.requestDomainVerification` and `auth.api.verifyDomain`.
- Specs never query real DNS: `apps/api/src/test-helpers/fake-dns.ts` replaces `resolveTxt` of `node:dns/promises`
  (`syncBuiltinESMExports`) and is the only way a spec touches DNS. Specs whose subject is not D9 mark the provider
  verified with `markProviderDomainVerified` (`apps/api/src/test-helpers/sso-flow.ts`).
- `resolveUser` (`resolveSsoUser`) runs on every SSO sign-in, inside the callback transaction: it links only a member
  of the provider org with a listed email domain (D2) and lets an unknown email through only when `jitEnabled` (D3).
  The pure policy (`decideSsoResolution`) also refuses a member that belongs to another organization (H1, defense in
  depth) and a member already linked to another identity (`sub`) of the same provider (CR-01).
- `trustIdpEmail` (additional field on `ssoProvider`, D10, default false) says whether the owner trusts the email the
  IdP sends. Unless it is exactly `true`, linking (D2) and JIT creation (D3) require `email_verified === true` in the
  verified id_token claims (`verifiedIdTokenClaims`, never `providerUser.emailVerified`, which the plugin forces to
  false), and an `email` claim in the id_token must match the provider email. A NULL value (row saved before the
  column) is untrusted. The refusal reason is `sso_email_unverified`, logged only.
- Every refusal returns the single code `SSO_REFUSED_CODE` (`sso_refused`) to the plugin, so the redirect URL never says
  why (D5). The precise reason (`SsoRejectReason`) goes to the server log only, without email or identifier.
- `databaseHooks.session.create.before` runs inside that same transaction on the SSO callback path. It reads through
  `getCurrentAdapter(context.context.adapter)` (never `authPool`, which cannot see the uncommitted user), sets
  `activeOrganizationId` to the provider org, and writes the JIT membership (viewer or member, never owner), so a
  failure rolls back the user too. A membership is only added for a user created by this very request
  (`markSsoUserCreation` in `user.create.before`).
- The `ssoProvider` table is created by `runBetterAuthMigrations`, never by Prisma. Whenever a plugin adds a
  table, update `apps/api/src/auth/better-auth-upgrade.spec.ts`.

## How to test

```bash
pnpm exec vitest run --root packages/auth
```

These specs are unit tests (sign-up gate, captcha, install code, link guard, OAuth
registration guard). End-to-end sign-up and OAuth flows on a real PostgreSQL live in
`apps/api/src/signup` and `apps/api/src/mcp`.

## Gotchas

- Changing a Better Auth hook or plugin can change the sign-up and OAuth behaviour for the
  whole instance: run the `apps/api` sign-up and MCP specs too.
- Redirect URIs of dynamically registered OAuth clients are checked by
  `isAllowedRedirectUri`; widen it only after a review.
- Secrets (`BETTER_AUTH_SECRET`, the captcha secret) come from the environment and are never logged.
- Better Auth owns its tables and migrates them additively (`runBetterAuthMigrations`, after `prisma migrate deploy`). Never drop a Better Auth column in a Prisma migration: an older version could not start again. `apps/api/src/auth/better-auth-upgrade.spec.ts` replays an upgrade from a real 1.6.18 database: update it when the major or minor version changes.
- `oauth.ts` keeps `enforcePerClientResources: false` (single resource `/mcp`) and `clientRegistrationDefaultApplicationType: "infer"`: without them, clients registered before 1.7 and loopback dynamic clients are refused.
