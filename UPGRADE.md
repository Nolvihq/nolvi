# Upgrading Nolvi

This document describes how to upgrade an existing self-hosted instance (v1.2 to v1.3, and the release after 1.3.0). The full install, backup and update procedure is in [docs/self-hosting.md](docs/self-hosting.md).

The commands below use `$COMPOSE`: set it first, as shown in [Before any update](#before-any-update), even if you jump straight to a section.

Some startup errors and log lines are still written in French. They are quoted word for word in code spans, so that you can search your logs for them.

## Before any update

Back up the database and the MinIO volume. Nolvi does not make any backup automatically.

Every stack command of this document uses `$COMPOSE`, defined in [docs/self-hosting.md](docs/self-hosting.md#backup-and-restore) on the compose file of your install, for example `COMPOSE="docker compose -f docker-compose.release.yml --env-file .env"`. The backup and restore commands of that section are the ones the release smoke runs.

```bash
$COMPOSE exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > nolvi-db.dump
```

The dump contains personal data: store it encrypted, off the host. To restore it into a recreated database:

```bash
$COMPOSE stop api
$COMPOSE exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
$COMPOSE exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' < nolvi-db.dump
$COMPOSE up -d api
```

The MinIO volume backup and restore are in [docs/self-hosting.md](docs/self-hosting.md#backup-and-restore).

## Renamed from Kessel to Nolvi

The project was called Kessel up to 1.3.0. The old names are not read any more, so an instance installed under the name Kessel must change the items below before it starts the new version.

| Before | After | What happens if you keep the old name |
|--------|-------|----------------------------------------|
| `KESSEL_AI_MODEL` | `NOLVI_AI_MODEL` | The model is empty, so AI generation is unavailable |
| `KESSEL_IMAGE_TAG` | `NOLVI_IMAGE_TAG` | `docker-compose.release.yml` pulls `latest` instead of your pinned version |
| `KESSEL_IMAGE_PREFIX` | `NOLVI_IMAGE_PREFIX` | The release scripts use the default prefix |
| `ghcr.io/assinscreedfc/kessel-*` | `ghcr.io/nolvihq/nolvi-*` | The `kessel-*` images get no new version |
| `X-Kessel-Event`, `X-Kessel-Timestamp`, `X-Kessel-Signature` | `X-Nolvi-Event`, `X-Nolvi-Timestamp`, `X-Nolvi-Signature` | Your webhook receivers no longer find the signature: update them before the upgrade |
| MCP scopes `kessel:read`, `kessel:write` | `nolvi:read`, `nolvi:write` | Assistants connected through OAuth must connect again. API keys keep working |
| Language cookie and storage key `kessel_lang` | `nolvi_lang` | Each user picks the language again once (the browser language applies meanwhile) |
| Repository variable `KESSEL_RELEASE_PUBLISH` (forks that run the release workflow) | `NOLVI_RELEASE_PUBLISH` | The release workflow builds and checks the images but never publishes them |

Storage names that are stored with your data keep working, because your `.env` already holds them: `POSTGRES_USER`, `POSTGRES_DB`, `MINIO_ROOT_USER`, `MINIO_ACCESS_KEY`, `MINIO_BUCKET` and `SIGNING_P12_PATH`. Only the defaults of `.env.example` changed. Do not rename them in an existing `.env`, and do not replace an existing `.env` with a copy of the new `.env.example`: PostgreSQL and MinIO read these names only when their volume is created, so the new defaults lock the API out of your data.

The bucket of the client portal files had no variable in the compose files before. Its default is now `nolvi-portal-files`. To keep the files already shared on the portal, add this line to `.env`:

```bash
MINIO_PORTAL_BUCKET=kessel-portal-files
```

## API key prefix

API keys start with `nolvi_live_` instead of `ksl_live_`, the prefix kept from the Kessel name. A key created before this
version is refused by the public API (`/api/v1`) and by the MCP server. Create a new key in Settings > API & webhooks,
update the integrations and assistants that use it, then revoke the old one.

## Python 3.13 for Factur-X

The Factur-X image is now based on `python:3.13-slim` (instead of 3.12). With compose, rebuild it with `$COMPOSE build facturx` or pull the release image with `$COMPOSE pull facturx`. Without Docker, `uv sync --frozen --no-dev` in the extracted `facturx` directory downloads a managed CPython 3.13 and recreates the `.venv` that was built on 3.12.

## Node 24 images

The API image is now based on `node:24-slim`, and the web and portal images build on `node:24-alpine` (instead of Node 22). Node 24 is the current long-term support line. Rebuild from source with `$COMPOSE build`, or pull the new release images with `$COMPOSE pull`. Installing from source still works with Node 22 or later.

## Redis service removed

The compose files no longer start Redis: no Nolvi code read it. Remove `REDIS_URL` from `.env` if you like (it is not read). The `redis` container of an existing install keeps running until you remove it (it holds no Nolvi data):

```bash
$COMPOSE up -d --remove-orphans
```

## Example secrets refused in production

Starting with the release after 1.3.0, the API refuses to start in production (the API image sets `NODE_ENV=production`) while a secret still has a value published in the repository: the example values of `.env.example` and the fixed test values. The migration step exits with code 3 and the log line starts with `Secrets d'exemple refusés en production :` (example secrets refused in production), followed by the names of the variables, never their values, and a pointer to `node scripts/init-env.mjs` and the commands of `.env.example`.

A new install generates every secret with `node scripts/init-env.mjs` (see [docs/self-hosting.md](docs/self-hosting.md#configure)). An existing instance that still uses an example value must rotate it before the update. Back up first. Generate each new value with the command given in `.env.example`, change it in `.env`, then run `$COMPOSE up -d`. What each rotation invalidates:

| Secret | What it protects | What the rotation invalidates, and what to do |
|--------|------------------|-----------------------------------------------|
| `BETTER_AUTH_SECRET` | Sessions and cookies, captcha challenges, payment links of kid `legacy`, and the stored signing key of the assistant connectors (table `jwks`) | Every user is signed out. Payment links signed with kid `legacy` (issued while `PAYMENT_LINK_SECRET` was empty) stop working: regenerate them from the invoice. The connector signing key can no longer be decrypted: delete it with `$COMPOSE exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "delete from jwks"'`, a new key is created at the next token, and each assistant connector must be connected again. This cleanup is not covered by the release smoke. |
| `PORTAL_JWT_SECRET` | Client portal sessions (7 days) | Clients are signed out of the portal and open a new magic link. Magic links not used yet stay valid: they are stored as hashes, not signed with this secret. |
| `WEBHOOK_ENCRYPTION_KEY` | The secrets of outgoing webhooks, encrypted at rest | Stored webhook secrets can no longer be decrypted and deliveries fail. Delete and recreate each webhook endpoint, then give the receivers their new signing secret. |
| `PAYMENT_LINK_SECRET` | Invoice payment links | Follow [Rotating the payment link secret](#rotating-the-payment-link-secret): with the old pair in `PAYMENT_LINK_SECRET_PREVIOUS`, links already sent stay valid. The old value is public: once the unpaid links are regenerated, remove it from `PAYMENT_LINK_SECRET_PREVIOUS`. |
| `STRIPE_WEBHOOK_SECRET` | The signature of Stripe webhooks | Nothing: the example value never matched a Stripe signature, so Stripe webhooks were already rejected. Set the real secret of your Stripe webhook, or leave the variable empty. |
| `MINIO_SECRET_KEY` | The access of the API to MinIO | Stored files are not touched. When the API uses the MinIO root account, set the same new value in `MINIO_ROOT_PASSWORD` and `MINIO_SECRET_KEY`. Back up the MinIO volume first: a root password change on an existing volume is not covered by the release smoke. |
| `SIGNING_P12_PASSPHRASE` | The certificate that signs proposals | Without a mounted certificate, nothing. With one, create the `.p12` again with the new passphrase (commands in `.env.example`) and mount it. Proposals already signed keep their signature. |
| `DATABASE_URL` | The password of the database role | PostgreSQL reads `POSTGRES_PASSWORD` only when its volume is created: change the role first: open `psql` with `$COMPOSE exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`, type `\password nolvi` (your `POSTGRES_USER`) and the new password twice, then `\q`, then set the same password in `POSTGRES_PASSWORD` and in `DATABASE_URL`, then run `$COMPOSE up -d`. No data is lost. This change is not covered by the release smoke. |

`STRIPE_SECRET_KEY` and `ANTHROPIC_API_KEY` are not refused: an example key opens no access, and an instance without Stripe starts with the example `STRIPE_SECRET_KEY`.

## Better Auth 1.7 (sign-in and assistant connectors)

Better Auth and its OAuth provider move from 1.6.18 to 1.7.28. Back up the database first (see [Before any update](#before-any-update)): the new tables and columns below are added to your database and are not removed by going back.

What happens on the first start of the new API:

1. `prisma migrate deploy` runs first, as always. It does not touch the Better Auth tables.
2. The migration step then runs the Better Auth migration. It only adds: nothing is dropped, renamed or rewritten, and no row is changed. It creates the tables `oauthResource`, `oauthClientResource` and `oauthClientAssertion`, adds nullable columns to `oauthClient` (`applicationType`, `clientCredentialsScopes`, `dpopBoundAccessTokens`, `jwks`, `jwksUri`, `backchannelLogoutUri`, `backchannelLogoutSessionRequired`, `clientDiscoveryId`), `oauthRefreshToken`, `oauthAccessToken`, `oauthConsent` and `jwks` (`alg`, `crv`), and creates a few indexes. The migration is safe to repeat at every start.
3. The columns `type` and `public` of `oauthClient` are no longer read by Better Auth 1.7. They stay in the table, nullable and unused. Do not drop them: keeping them lets you go back to the previous version from your backup or from the same database.
4. The first time an assistant asks for a token, the resource `<BETTER_AUTH_URL>/mcp` is recorded in `oauthResource`.

What does not change: passwords, sessions, organizations, API keys, and the signing key of the connector tokens (table `jwks`, encrypted with `BETTER_AUTH_SECRET`). Keep `BETTER_AUTH_SECRET` as it is.

Assistants already connected (Claude, ChatGPT or any other connector registered through dynamic client registration) keep working. They do not need to connect again: tokens issued before the upgrade stay valid until they expire, and refresh tokens keep working. A connector that is registered after the upgrade works as before; clients that redirect to `http://localhost` or `http://127.0.0.1` (Claude Code, MCP Inspector) still register without extra settings.

Behaviour changes to know about:

- Dynamic client registration (open to assistants without an account) now refuses the metadata `backchannel_logout_uri`, `jwks`, `jwks_uri`, `software_statement`, `post_logout_redirect_uris`, `subject_type`, `resources`, `dpop_bound_access_tokens: true` and any `token_endpoint_auth_method` other than `none`, `client_secret_basic` and `client_secret_post`, answering `invalid_client_metadata`. Version 1.7 would accept them and then call URLs chosen by the registering client. Claude and ChatGPT do not send them.
- The public URL `BETTER_AUTH_URL` is part of the connector contract: the resource recorded in `oauthResource` is never rewritten. If you change the URL of the instance, connectors must connect again, as before.
- A client can now send `max_age` to force a recent sign-in. Nolvi connectors do not send it.
- Better Auth 1.7 refuses to add a required column without a default value to a table that already holds rows, and the migration step stops with an error instead. None of the changes above does this. If you added your own required columns to a Better Auth table by hand, the migration step exits with code 1 and names the column.

## Portal service and Caddy ports

The client portal now has its own service and its own origin:

- The compose files have a `portal` service (the portal front end served by nginx, internal network only). `caddy` depends on it. A source install builds it with `$COMPOSE up -d --build`; a release install pulls `ghcr.io/nolvihq/nolvi-portal`.
- The bundled `Caddyfile` has a second site, `:5174`, that serves the portal and sends only `/portal/*` to the API. If you maintain your own `Caddyfile`, add this site. In production, replace `:5174` with the portal domain and set `PORTAL_APP_URL` to it: magic links are built from `PORTAL_APP_URL` and must land on this site.
- Caddy publishes three host ports, configurable in `.env`: `CADDY_HTTP_PORT` (default 80), `CADDY_HTTPS_PORT` (default 443) and `CADDY_PORTAL_PORT` (default 5174). Change them only if a port is taken, and update `BETTER_AUTH_URL`, `APP_ORIGIN` and `PORTAL_APP_URL` accordingly.
- Release installs use `docker-compose.release.yml` with `NOLVI_IMAGE_TAG` (default `latest`) to choose the version: see [docs/self-hosting.md](docs/self-hosting.md#update).

## Upgrading a v1.2 instance

Up to v1.2, the schema was created by a direct sync, without a migration history. From v1.3, the schema is applied only by versioned migrations.

On the first start of the v1.3 API:

1. the API compares your database with the reference v1.2 schema;
2. if the database is identical, the `_prisma_migrations` history is created automatically (baseline), then the v1.3 migrations are applied;
3. if the database differs, the container refuses to start and exits with code 2, without writing anything. The `api` service uses `restart: unless-stopped`, so Docker starts the container again; each start stops at once with the same message, and the database is never written to.

Possible causes of a code 2: a column or table added by hand, a modified index, an instance left on a version older than v1.2, or a migration partly applied by a third-party tool.

What to do after a code 2:

1. read the message in `$COMPOSE logs api`: it describes the difference found;
2. restore the backup, or undo the manual change that caused the difference;
3. if the instance is on v1.1, follow the next section;
4. run `$COMPOSE up -d` again.

## Exit code 3: invalid configuration

An exit code 3 means a required setting is missing or invalid. `$COMPOSE logs api` names it, for example `BETTER_AUTH_URL` (the public URL of the instance, `https://...`) or `DATABASE_URL`. The entrypoint does not retry the migration: each start stops at once with the message, with no retry loop inside the container. Because `restart: unless-stopped` applies, Docker keeps restarting the container, with a growing delay, until the setting is fixed. Read `$COMPOSE logs api`, fix `.env`, then run `$COMPOSE up -d` again.

## Instances still on v1.1

Go through the v1.2 image first (start it once, until the API answers on `/api/health`), then move to v1.3. The automatic baseline recognises only the v1.2 schema.

## Deposits and collected revenue

On deployment, the collected revenue of past months rises once. Deposits and balances collected before v1.3 that have no invoice are now counted excluding VAT (HT) in their real month of collection. This change is expected and does not happen again on later deployments.

- The invoiced revenue of an invoice that was already issued does not change: no deposit invoice is created retroactively.
- For a final invoice issued after the upgrade that takes over an earlier deposit without an invoice, the excluding-VAT amount of that deposit is added to the invoiced revenue of the invoice's month. For an invoice issued before the upgrade, it enters only the cumulative profitability of the project, never the monthly series.
- Pending balance payments that were created automatically before v1.3 disappear from the lists and are not counted in any aggregate. No call is made to Stripe and no payment is cancelled.
- The excluding-VAT amount of a historical deposit is recalculated from the frozen budget of the project; an unreadable budget falls back to the default VAT rate of the organisation. Have your accountant review these amounts.

### Payments collected during the upgrade

The API applies the migrations itself when its container starts. Do not run `prisma migrate deploy` by hand while the old API is still running, and stop any second instance before you start v1.3.

If a deposit is nevertheless collected by an earlier version on a database that is already migrated (second instance, migration run by hand, temporary return to the v1.2 image), it is attached to the historical deposits at the next API start. It is counted in its month of collection (the last update date of the payment), without a deposit invoice, and it appears in "Deposits to deduct" as a deposit without an invoice. The number of attached payments appears in `$COMPOSE logs api`.

Such a deposit must be deducted from the balance of the project. Issuing a balance that does not deduct it is refused, and the issue dialog offers "Deduct from this invoice". Review the draft balances after a start whose logs report attached deposits. Deposits collected before the upgrade and marked by the migration do not trigger this refusal. A balance that was already a draft at the time of the upgrade can therefore go out without deducting them: check each of these drafts before you issue it.

The columns concerned in the `Payment` table are `legacyUninvoiced` (historical deposit without an invoice) and `legacySweptAt` (date of the attachment at start, empty for a deposit marked by the migration).

## Refunds on credit notes

Issuing a credit note on an invoice paid through Stripe now refunds the collected amount to the original payment method, once. The credit note button is the owner's consent, and the dialog says what will happen before the click. The refund is always for the full collected amount: partial refunds do not exist. An invoice paid outside Stripe (transfer, cheque, cash) gets a "refund to do" entry on the credit note instead, which the owner marks as done once the money has been returned.

### Stripe dashboard

Add these four events to the existing webhook endpoint: `refund.updated`, `refund.failed`, `charge.dispute.created` and `charge.dispute.closed`. The events `payment_intent.succeeded` and `payment_intent.payment_failed` are already there. If you use a restricted API key, grant it Refunds (write) and Disputes (read).

Without `STRIPE_WEBHOOK_SECRET`, or without these events, refunds still work: a reconcile job runs every ten minutes and updates the status of each pending refund from Stripe. Webhooks only make the status change faster.

### Upgrade behaviour

Credit notes issued before this version are never refunded by Nolvi, whether or not the invoice was paid through Stripe. Refund those by hand if needed.

### Money facts to know

- Stripe does not return its processing fees when a payment is refunded. The customer gets the full amount back, the fees stay with Stripe.
- A SEPA Direct Debit refund can fail weeks after it was accepted, and the customer can also dispute the debit with their bank. Check Stripe before you refund the same customer by hand, or you may credit them twice.
- Stripe refuses refunds on payments older than about six months. Nolvi then creates a "refund to do" entry instead.

### Assistants and API keys

Assistants connected through MCP and clients using an API key cannot trigger, read or be notified about refunds. Refunds stay an owner action in the Nolvi interface, and no outbound webhook event is sent for them.

## Single sign-on (OIDC)

Members can sign in with an OpenID Connect identity provider that the owner of the organization sets up in **Settings > Single sign-on**. The walkthrough, with Authentik and Authelia, is in [docs/self-hosting.md](docs/self-hosting.md#single-sign-on-oidc).

- **Database.** The `ssoProvider` table is created by the Better Auth migrations when the API starts. There is nothing to run.
- **Trusted origins.** An identity provider is only reached when its origin is in `BETTER_AUTH_TRUSTED_ORIGINS`, and the API must be restarted after the change. The compose files now pass this variable to the `api` service (empty by default, which changes nothing). If you use your own compose file, add `BETTER_AUTH_TRUSTED_ORIGINS: ${BETTER_AUTH_TRUSTED_ORIGINS:-}` to the `api` environment. List only the identity provider of the organization: each listed origin is also trusted for CSRF checks.
- **Client secret and backups.** The client secret of each provider is stored in clear text in the database (`ssoProvider.oidcConfig`). The API never returns it and never writes it to the logs, but a database dump contains it. Treat database backups as sensitive, as they already are for sessions and accounts.
- **Identity provider email.** Nolvi now requires the `email_verified` claim of the ID token to be true before it links an existing member or creates a just-in-time account. A new option, **Trust the identity provider's email**, turns the check off for the provider. It is unchecked by default. For example, an Authentik provider that sends `email_verified` as false (the default since authentik 2025.10), or an Authelia client that keeps `email_verified` out of the ID token, refuses every SSO sign-in until the owner checks the box or you fix the claim on the identity provider side. The refusals appear in the API log with the reason `sso_email_unverified`. See [docs/self-hosting.md](docs/self-hosting.md#authentik).
- **Domain verification.** The email domains of each provider must be proven with a DNS TXT record before anyone signs in with SSO. The `domainVerified` column is added by the Better Auth migrations when the API starts. A provider starts unverified and refuses every SSO sign-in until the owner publishes the records and clicks **Verify** in **Settings > Single sign-on**. Password sign-in is unaffected. A provider needs both the verified domains and, if its identity provider does not declare the email verified, the option described in **Identity provider email** above. See [docs/self-hosting.md](docs/self-hosting.md#verify-the-domains).
- **Just-in-time accounts.** Off by default. When the owner turns them on, they are not subject to `SIGNUP_MODE`: anyone who authenticates with an address on an allowed domain joins the organization as viewer (default) or member, never as owner.
- **SAML.** Not available in this edition.

## Outgoing webhooks: public https targets only

A webhook endpoint now has to use `https` and resolve to a public address. Registering a URL that points to the
instance, a private network, a link-local address (such as `169.254.169.254`) or another reserved range answers 400.
The check runs again when each delivery connects, and redirects are no longer followed. Deliveries never go through a
proxy set in the environment. If your network forces outbound traffic through a proxy, give the proxy its own list of
allowed destinations.

Endpoints registered before the update are kept. Those that point to `http` or to a private address get `FAILED`
deliveries and receive nothing. Check `GET /api/v1/webhooks` after the update:

- move a public receiver to `https`;
- if a receiver is on your own network on purpose (n8n on the LAN, for example), set
  `WEBHOOK_ALLOW_PRIVATE_TARGETS=true` in `.env` and restart the API.

## Node 22 image

The API image is now based on `node:22-slim` (instead of `node:20-slim`). If you install from source, rebuild the image: `$COMPOSE build api`. With the release images, pull it: `$COMPOSE pull api`. For local development, use Node 22.

## New environment variables

| Variable | Default | Behaviour if absent |
|----------|---------|---------------------|
| `PAYMENT_LINK_SECRET` | none (32 characters minimum) | Falls back to `BETTER_AUTH_SECRET` (kid `legacy`) with a warning at start; the API starts anyway |
| `PAYMENT_LINK_KID` | `v1` | Identifier of the current secret |
| `PAYMENT_LINK_SECRET_PREVIOUS` | empty | Older secrets that are still accepted, in the format `kid:secret,kid:secret` |
| `SMTP_HOST` | none | Console mode: emails are logged, and sending is disabled in the interface |
| `SMTP_PORT` | `587` | |
| `SMTP_SECURE` | `false` | |
| `SMTP_USER` | none | |
| `SMTP_PASSWORD` | none | |
| `MAIL_FROM` | none | Required as soon as `SMTP_HOST` is set |
| `SIGNUP_MODE` | `closed` | Signup closed: the first account is opened with the installation code. `open` requires `SMTP_HOST` (otherwise the API refuses to start) |
| `CAPTCHA_ENABLED` | `false` | No captcha on signup |
| `QUOTA_AI_PER_MONTH`, `QUOTA_PDF_PER_MONTH` | empty | Unlimited in closed mode unless set (an explicit value applies in both modes); 20 AI generations and 50 PDFs per month per organisation by default in open mode |
| `DEMO_ACCOUNT_EMAIL`, `DEMO_ACCOUNT_PASSWORD` | empty | No demo box. Set both on a public demo instance: the sign-in page then shows this account with copy buttons. The values are public (served by `GET /api/public/signup-config`), so use a throwaway account whose data is reset |
| `DASHBOARD_RATE_LIMIT_PER_MIN` | `600` | Requests per minute and per signed-in user, all dashboard routes together; beyond it the API answers 429 |
| `PDF_MAX_CONCURRENCY` | `2` | Maximum number of PDFs (proposals and invoices) rendered at the same time; the others wait their turn. If set, it must be a whole number of at least 1, or the API refuses to start |
| `LEGAL_TERMS_VERSION`, `LEGAL_PRIVACY_VERSION` | bundled version | Format `YYYY-MM-DD`; changing it asks every account to accept again |
| `LEGAL_TERMS_FILE`, `LEGAL_PRIVACY_FILE` | empty | Bundled template, to be completed (in production, a text that still holds a to-be-completed marker is replaced by a neutral notice); otherwise the path of a Markdown file mounted in the container |
| `EXPORT_TTL_DAYS` | `7` | Validity of the export download links, from 1 to 30 days |
| `PROCESSOR_{HOSTING,SMTP,STRIPE,AI}_{NAME,COUNTRY,ROLE}`, `PROCESSOR_AI_REGION` | empty | Processors shown in the privacy policy |
| `AI_PROVIDER` | empty | AI disabled. Values: `anthropic`, `bedrock`, `openai-compatible` (see "AI: declared provider") |
| `AI_BASE_URL`, `AI_API_KEY`, `AI_AWS_REGION` | empty | Required depending on the declared provider |
| `APP_ORIGIN` | `http://localhost` | Public origin of the application |
| `EINVOICE_CREDENTIALS_KEYS` | empty | Keyring `kid:<64 hex>,kid:<64 hex>` that encrypts the credentials of the approved e-invoicing platform (PA). Without it, connecting to a PA answers that it is not configured; the API starts anyway |
| `NOLVI_LICENSE_KEY` | empty | Free edition. Only an enterprise build reads the key. A refused or expired key logs one warning and changes nothing, and the API starts whatever the value |
| `STORAGE_DRIVER` | empty | Means `s3` (MinIO or any S3-compatible service): nothing to do for a compose instance. `local` stores files on the API host disk under `STORAGE_LOCAL_DIR`, for installs without MinIO (see "File storage" in [docs/self-hosting.md](docs/self-hosting.md)) |
| `STORAGE_LOCAL_DIR` | empty | Absolute path of the root of the `local` driver. Required when `STORAGE_DRIVER=local`, ignored otherwise |
| `WEBHOOK_ALLOW_PRIVATE_TARGETS` | `false` | Outgoing webhooks only reach `https` URLs that resolve to public addresses. `true` also accepts `http` and private, loopback and link-local addresses (see "Outgoing webhooks: public https targets only") |
| `BETTER_AUTH_TRUSTED_ORIGINS` | empty | No extra trusted origin in production, the local development origins (`http://localhost:5173,http://localhost:5174`) otherwise. List the origin of your SSO identity provider here (see "Single sign-on (OIDC)") |
| `STORAGE_LOCAL_MIN_FREE_BYTES` | empty | `local` driver only: free space, in bytes, kept on the partition. Below it uploads are refused with HTTP 507. Empty means 1 GiB, `0` turns the check off |

The API now refuses to start in `s3` mode (the default) without `MINIO_ACCESS_KEY` and `MINIO_SECRET_KEY`. Every compose instance already sets both, so nothing changes for it. Switching an existing instance from `s3` to `local` does not move the stored files: copy them out of the MinIO buckets first, or keep `s3`.

## Enterprise edition directory (ee/)

The repository now has an `ee/` directory with its own license (`ee/LICENSE`). The public images do not contain it, so a license key changes nothing on them. There is nothing to do when you update.

## AI: declared provider (AI_PROVIDER)

AI no longer starts on the `ANTHROPIC_API_KEY` key alone, and Nolvi no longer has a default model: the provider and the model are the ones you declare.

**If your instance used AI with `ANTHROPIC_API_KEY` alone**, add to your `.env`:

```
AI_PROVIDER=anthropic
NOLVI_AI_MODEL=<identifier of the model to use>
```

Without `AI_PROVIDER`, the API starts, AI is disabled and the log says: `ANTHROPIC_API_KEY est renseignée mais AI_PROVIDER est vide : l'IA est désactivée. Ajoutez AI_PROVIDER=anthropic et le modèle pour la réactiver (voir UPGRADE.md).` In English: `ANTHROPIC_API_KEY` is set but `AI_PROVIDER` is empty, so AI is disabled; add `AI_PROVIDER=anthropic` and the model to enable it again.

An incomplete configuration prevents the API from starting, with a message that names the missing variables (for example `Configuration IA incomplète : AI_PROVIDER=openai-compatible exige AI_BASE_URL. Renseignez-les, ou videz AI_PROVIDER pour désactiver l'IA.`, which means: incomplete AI configuration, `AI_PROVIDER=openai-compatible` requires `AI_BASE_URL`; set them, or empty `AI_PROVIDER` to disable AI). An unknown value of `AI_PROVIDER` is refused in the same way.

Variables required per provider (`NOLVI_AI_MODEL` is always required):

| `AI_PROVIDER` | Required variables | Optional |
|---------------|--------------------|----------|
| `anthropic` | `ANTHROPIC_API_KEY` | |
| `openai-compatible` (Mistral, Scaleway, OVHcloud, Ollama, OpenAI) | `AI_BASE_URL` | `AI_API_KEY` (local server without a key) |
| `bedrock` | `AI_AWS_REGION` | AWS credentials through the default chain |

Also declare `PROCESSOR_AI_NAME`, `PROCESSOR_AI_COUNTRY` and `PROCESSOR_AI_REGION`: the privacy policy shows the AI processor only if AI is configured, with these values ("Not provided" if empty). Nothing is deduced from the provider URL.

Timeouts: each call to the provider lasts at most 120 s, one automatic retry is made when the model's answer is malformed, and the worst case end to end is about 8 minutes (2 application attempts, one retry by the `anthropic` SDK or 2 `bedrock` attempts, 120 s each; `openai-compatible` has no transport retry, so 4 minutes at most). Set the read timeout of your reverse proxy accordingly.

`openai-compatible` provider: it covers Mistral, Scaleway, OVHcloud, Ollama and OpenAI, through `POST {AI_BASE_URL}/chat/completions` with `response_format: json_object`. The `max_tokens` parameter is sent: OpenAI reasoning models that require `max_completion_tokens` are not supported. Choose a model whose context is at least 16,000 tokens (the brief, the price grid and the won examples fit in this budget). Support for `response_format: json_object` depends on the service: no model is announced as "tested" without a real run.

Changing `AI_PROVIDER`, the model or a key requires a restart of the API: the configuration is read at start, with no hot switch.

## Rotating the payment link secret

1. Put the old pair in `PAYMENT_LINK_SECRET_PREVIOUS` (`<old kid>:<old secret>`).
2. Set the new secret in `PAYMENT_LINK_SECRET` and a new `PAYMENT_LINK_KID`.
3. Restart the API.

Links that were already sent stay valid: they are checked by fingerprint and tied to their kid.

Do not rotate `BETTER_AUTH_SECRET` while inherited links (kid `legacy`) must still be shown again: you would have to regenerate them.

## Rotating the key of the approved platform credentials

1. Generate a new key: `node -e "console.log('k2:'+require('crypto').randomBytes(32).toString('hex'))"`.
2. Put it FIRST in `EINVOICE_CREDENTIALS_KEYS` and keep the old one after it: `k2:<new>,k1:<old>`.
3. Restart the API.

Credentials that are already saved stay readable, because each connection keeps the identifier of the key that encrypted it. New connections use the first key. Remove the old key only when no connection uses it any more, or have the platform reconnected from the settings.

## Existing payment links

Invoice payment links that were already issued (unpaid) expire 30 days after the v1.3 deployment. After that, regenerate the link from the invoice.

## Fresh install

1. `node scripts/init-env.mjs` writes `.env` with generated secrets, `PAYMENT_LINK_SECRET` included. Without Node.js, copy `.env.example` and generate each secret with `openssl` as described in [docs/self-hosting.md](docs/self-hosting.md#configure): an example value is refused in production.
2. **Required**: `PAYMENT_LINK_SECRET` must be set in `.env` before the first start (`openssl rand -base64 48` when you generate it by hand).
3. Optional: configure `SMTP_*` and `MAIL_FROM` to enable email sending.
4. `docker compose -f docker-compose.release.yml --env-file .env up -d` (release images) or `docker compose -f docker-compose.yml --env-file .env up -d --build` (from source).
5. Create the first account with the installation code (see the next section).

An instance that is updated without `PAYMENT_LINK_SECRET` starts anyway, so that an existing self-hosted instance is not cut off. While the fallback to `BETTER_AUTH_SECRET` is active, the API logs an explicit warning at start: `PAYMENT_LINK_SECRET absent`. Add the variable at the next maintenance.

## Signup, onboarding and GDPR (v1.3 phase 4)

This section describes what the phase changes for the operator. The bundled legal texts are templates: have a lawyer review them before you open the instance to the public.

### Signup mode: `SIGNUP_MODE`

- **`closed` (default)**: an instance without any account prints an installation code in `$COMPOSE logs api`. Enter it on the sign-in page to create the first account. The code changes at every API restart as long as no account exists, and stops working once the first account is created. After that, signup is closed.
- **`open`**: trial instance, open to anyone. This mode requires an SMTP server: without `SMTP_HOST`, the API refuses to start with `SIGNUP_MODE=open exige un serveur SMTP : renseignez SMTP_HOST ou passez SIGNUP_MODE=closed.` (SMTP is required in open mode: set `SMTP_HOST` or switch to `SIGNUP_MODE=closed`) and exits with a non-zero code. The default quotas are 20 AI generations and 50 PDFs per month per organisation; override them with `QUOTA_AI_PER_MONTH` and `QUOTA_PDF_PER_MONTH`.

### Existing accounts

On the first start, accounts that already exist are marked "email verified" once. At their next sign-in, an acceptance screen shows them the terms of use and the privacy policy in force.

### Resetting a password without SMTP

Without SMTP, the "Forgot password" link sends nothing. An administrator with access to the container resets the password with one command. `$COMPOSE` is the compose command of your install, defined in [Before any update](#before-any-update):

```bash
$COMPOSE exec api node apps/api/dist/cli.js reset-password <email>
```

The command replaces the password, closes all sessions of the account and prints a single line on the terminal: `Nouveau mot de passe pour <email> : <password>` (new password for the account). This password is not written to any application log: note it, pass it to the person and ask them to change it. Do not redirect the output of the command to a file or to a log. The command also deletes the reset links still pending for this account. When `SMTP_HOST` is set, the command refuses: the user goes through "Forgot password" on the sign-in page.

### Before opening signup (`SIGNUP_MODE=open`)

Opening signup is the last setting to change. Until these points are in place, verification emails risk landing in spam and signups risk staying blocked.

1. **SPF**: the sending domain authorises the SMTP provider.
2. **DKIM**: the provider's keys are published in the DNS zone.
3. **DMARC**: start with a `p=none` policy, with a report address, before you tighten it.
4. **Alignment**: the domain of `MAIL_FROM` is the one signed by DKIM and covered by SPF.
5. **Real send**: send a verification email to an external mailbox (not an alias of your domain) and read the `Authentication-Results` header: SPF, DKIM and DMARC must all show `pass`.

### Network and addresses

- Behind a reverse proxy other than the bundled Caddy, configure the trusted proxies so that `X-Forwarded-For` gives the real client address: the signup rate limit and the audit depend on it.
- Never publish port 3000 of the API (no `ports:` on the `api` service): only Caddy must reach it. Direct access allows `X-Forwarded-For` to be forged and bypasses the signup rate limit.
- If a CDN or another proxy sits in front of Caddy, declare it explicitly in the `trusted_proxies` of Caddy. Without this, Caddy does not trust the header passed by the CDN and every request appears to come from the CDN.
- The installation code is written in clear text in the logs of the API container. Once the first account is created it is no longer useful, but it stays in the log aggregator if you use one: restrict access to these logs, or purge the line after installation.
- After 20 wrong entries of the installation code (all addresses together), Nolvi draws a new code and writes it to the logs again: the previous code is worth nothing. A third party can therefore make a code stale without guessing anything: if your entry is refused while the code is correct, read the last `Code d'installation` line of the API container logs and use that one. As long as the first account does not exist, the API must not be exposed to the Internet without access control.
- `BETTER_AUTH_URL` must be the public HTTPS URL: the links of the verification and reset emails are built from it.

### Security headers

The bundled `Caddyfile` sets three headers on all responses (web, API and Caddy errors), which replace those of the upstream:

- `Referrer-Policy: no-referrer`: the password reset link carries its token in the URL.
- `X-Content-Type-Options: nosniff`: the browser does not guess the type of a downloaded file (exports, portal files).
- `X-Frame-Options: DENY`: no Nolvi page can be embedded in an iframe of another site. Stripe payment is not affected: it is a Stripe iframe inside our pages, not the other way round. If you want to embed a Nolvi page elsewhere, replace this header with `Content-Security-Policy "frame-ancestors https://your-site.example"`.

`Strict-Transport-Security` is not set: the bundled `Caddyfile` listens on HTTP (`:80`), without TLS, and a browser ignores this header over HTTP. When you replace `:80` with your domain (Caddy then obtains the certificate and terminates TLS), add this to the `header` block:

```
Strict-Transport-Security "max-age=31536000"
```

Add it only once HTTPS is verified end to end: the browser will then refuse HTTP for this domain for one year. Behind another reverse proxy that terminates TLS, set the header on that proxy. No `Content-Security-Policy` is provided: it must allow `js.stripe.com` and depends on your deployment.

After you edit the `Caddyfile`, validate it before restarting: `docker run --rm -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2 caddy validate --config /etc/caddy/Caddyfile`.

### Legal texts

The terms of use and the privacy policy are templates. To replace them, mount a Markdown file read-only in the API container and give its path in `LEGAL_TERMS_FILE` and `LEGAL_PRIVACY_FILE`. Then change `LEGAL_TERMS_VERSION` and `LEGAL_PRIVACY_VERSION` (format `YYYY-MM-DD`): every account will have to accept the new version. Declare your processors with the `PROCESSOR_*` variables so that they appear in the privacy policy. In production, Nolvi does not serve a text that still contains a marker such as `[to be completed by the operator]`: it logs a warning and shows a neutral notice until you mount a completed file. Nolvi does not set a retention period and is not legal advice: these choices are your responsibility.

Mount each file directly: a file bind mount (`./cgu.md:/legal/cgu.md:ro`), not a Docker secret directory or a Kubernetes ConfigMap. These mounts expose the file through a symbolic link (`..data/`) that leaves the directory of the designated file; Nolvi refuses this case (protection against symbolic links to the outside) and the API answers 503 on the text concerned, permanently. When a text answers 503, the API logs carry a line `Texte légal indisponible : terms (ENOENT)` (legal text unavailable): the code is `ENOENT` (file missing), `EACCES` (read permission missing), `OUTSIDE_MOUNT` (symbolic link going out), `PATH_TRAVERSAL`, `NOT_A_FILE` or `TOO_LARGE` (more than 200 KB). The path never appears there.

### Exports

Each user can request an export of their personal data (GDPR). The organisation also has a monthly export, which requires a configured SMTP to send the download link. The validity of the links is set with `EXPORT_TTL_DAYS`.

Some behaviours to know about:

- **Capped archive.** The documents of an archive (invoice and credit note PDFs, Factur-X, proposals, portal files) are capped at 1 GiB in total. Beyond that, the remaining documents are not included: `manifest.json` lists them in `missing` with the reason `archive_size_limit`.
- **Interrupted exports.** An export that has been running for more than about 17 minutes (generation, sending the email, margin) is considered dead. It is no longer picked up at start if it is more recent: the 04:00 run marks it as failed with `INTERRUPTED`, and the monthly export of the month concerned is restarted by hand from the data page.
- **Stuck generation.** A generation that never returns (a network call without a timeout) is abandoned after the same delay of about 17 minutes: the queue moves on, the API logs `Export <id> abandonné : plafond … dépassé` (export abandoned, cap exceeded), and the row can expire like that of a dead process. The abandoned task is not stopped (Node cannot interrupt a call in progress); it can no longer move the row to `DONE` once the expiry has closed it.
- **Possible duplicate email.** If the SMTP server takes more than 30 seconds to answer and then sends late, or if the export fails after sending, the owner can receive the email of the month and still see a failed row. A manual retry will then send a second email.
- **Manual retry.** It stays allowed when the monthly export is disabled: only the automatic run depends on the setting.
- **Organisation deletion.** The route is limited to 5 requests per 15 minutes per user (429 beyond that). A lock or a statement that takes too long answers 503 without deleting anything: try again. If an export finished after the storage purge (an unlikely case), its archive would stay under `exports/{organisation id}/`: remove it by hand.
- **Connection loss during organisation deletion.** If the connection to Postgres drops exactly during the `COMMIT`, the API answers with an error without knowing whether the deletion was committed. When it was, the data is gone but the storage purge did not happen: the objects stay under `invoices/{organisation id}/`, `exports/{organisation id}/` (signed bucket) and `portal/{organisation id}/` (portal bucket). If, after such an error, the organisation no longer exists, remove these prefixes by hand. Rare case, accepted: one instance per customer.
- **Advisory lock and generation in progress.** The scheduled runs (monthly export, cleanup) execute under a Postgres advisory lock tied to the connection. If this connection drops, Postgres releases the lock but the task in progress is not stopped: a second instance could then take the lock and run the same pass in parallel. The status transitions of the exports are conditional in the database, but an export email can go out twice. Accepted case: Nolvi assumes a single API instance per customer (see "Network and addresses").

### Variables passed by the compose file

`docker-compose.yml` now passes `STRIPE_SECRET_KEY`, `PORTAL_JWT_SECRET` and `WEBHOOK_ENCRYPTION_KEY` to the API from your `.env`, in addition to the variables of this phase. Check that they are set there before the update.
