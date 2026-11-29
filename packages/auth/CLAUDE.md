# @kessel/auth

## Purpose

Identity for Kessel: Better Auth configuration (email and password, organizations),
sign-up gate (captcha, install code, mail checks), the OAuth provider used by the MCP
assistants, and the helpers `apps/api` needs to boot it. Nx tags: `type:domain`, `scope:auth`.

## Allowed dependencies

- `@kessel/shared` only (and its own name). The `scope:auth` constraint also tolerates
  `@kessel/db`, but nothing here imports it today.
- Runtime libraries: `better-auth`, `@better-auth/oauth-provider`, `altcha-lib`,
  `mailchecker`, `pg`.

## Entry points

`src/index.ts` exports:

- `auth`, `Auth`, `closeAuthPool`, `runBetterAuthMigrations`.
- `grandfatherExistingUsers`, `armInstallCode`, `consumeInstallCode`, `isInstallCodeArmed`.
- `ensureUserOrganization`, `setAuthMailer`, `isAuthMailerRegistered`, `describeError`, `formatLoggedError`.
- `createAltchaChallenge`, `altchaSecretFromEnv`.
- `oauthPlugins`, `mcpResourceUrl`, `oauthIssuerUrl`, `guardOAuthRegistration`, `isAllowedRedirectUri`.

## Org isolation notes

Better Auth is the canonical source of the organization identity: its
`session.activeOrganizationId` is the `orgId` that `forOrg` receives everywhere else.
Do not invent a second org id space. Mail goes out through the mailer registered with
`setAuthMailer`, so this package never depends on the API's mail module.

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
