# Upgrading Kessel (v1.2 to v1.3)

This document describes how to upgrade an existing self-hosted instance, and how to install a new one.

Some startup errors and log lines are still written in French. They are quoted word for word in code spans, so that you can search your logs for them.

## Before any update

Back up the database. Kessel does not make any backup automatically.

```bash
docker compose exec postgres pg_dump -U <user> -d <db> -Fc > kessel-<date>.dump
```

Replace `<user>` and `<db>` with `POSTGRES_USER` and `POSTGRES_DB` from your `.env`. To restore: `pg_restore -U <user> -d <db> --clean kessel-<date>.dump`.

## Upgrading a v1.2 instance

Up to v1.2, the schema was created by a direct sync, without a migration history. From v1.3, the schema is applied only by versioned migrations.

On the first start of the v1.3 API:

1. the API compares your database with the reference v1.2 schema;
2. if the database is identical, the `_prisma_migrations` history is created automatically (baseline), then the v1.3 migrations are applied;
3. if the database differs, the container refuses to start and exits with code 2, without writing anything. The `api` service uses `restart: unless-stopped`, so Docker starts the container again; each start stops at once with the same message, and the database is never written to.

Possible causes of a code 2: a column or table added by hand, a modified index, an instance left on a version older than v1.2, or a migration partly applied by a third-party tool.

What to do after a code 2:

1. read the message in `docker compose logs api`: it describes the difference found;
2. restore the backup, or undo the manual change that caused the difference;
3. if the instance is on v1.1, follow the next section;
4. run `docker compose up -d` again.

## Exit code 3: invalid configuration

An exit code 3 means a required setting is missing or invalid. `docker compose logs api` names it, for example `BETTER_AUTH_URL` (the public URL of the instance, `https://...`) or `DATABASE_URL`. The entrypoint does not retry the migration: each start stops at once with the message, with no retry loop inside the container. Because `restart: unless-stopped` applies, Docker keeps restarting the container, with a growing delay, until the setting is fixed. Read `docker compose logs api`, fix `.env`, then run `docker compose up -d` again.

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

If a deposit is nevertheless collected by an earlier version on a database that is already migrated (second instance, migration run by hand, temporary return to the v1.2 image), it is attached to the historical deposits at the next API start. It is counted in its month of collection (the last update date of the payment), without a deposit invoice, and it appears in "Deposits to deduct" as a deposit without an invoice. The number of attached payments appears in `docker compose logs api`.

Such a deposit must be deducted from the balance of the project. Issuing a balance that does not deduct it is refused, and the issue dialog offers "Deduct from this invoice". Review the draft balances after a start whose logs report attached deposits. Deposits collected before the upgrade and marked by the migration do not trigger this refusal. A balance that was already a draft at the time of the upgrade can therefore go out without deducting them: check each of these drafts before you issue it.

The columns concerned in the `Payment` table are `legacyUninvoiced` (historical deposit without an invoice) and `legacySweptAt` (date of the attachment at start, empty for a deposit marked by the migration).

## Node 22 image

The API image is now based on `node:22-slim` (instead of `node:20-slim`). Rebuild the image: `docker compose build api`. For local development, use Node 22.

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
| `QUOTA_AI_PER_MONTH`, `QUOTA_PDF_PER_MONTH` | empty | Unlimited in closed mode; 20 AI generations and 50 PDFs per month per organisation in open mode |
| `LEGAL_TERMS_VERSION`, `LEGAL_PRIVACY_VERSION` | bundled version | Format `YYYY-MM-DD`; changing it asks every account to accept again |
| `LEGAL_TERMS_FILE`, `LEGAL_PRIVACY_FILE` | empty | Bundled template, to be completed; otherwise the path of a Markdown file mounted in the container |
| `EXPORT_TTL_DAYS` | `7` | Validity of the export download links, from 1 to 30 days |
| `PROCESSOR_{HOSTING,SMTP,STRIPE,AI}_{NAME,COUNTRY,ROLE}`, `PROCESSOR_AI_REGION` | empty | Processors shown in the privacy policy |
| `AI_PROVIDER` | empty | AI disabled. Values: `anthropic`, `bedrock`, `openai-compatible` (see "AI: declared provider") |
| `AI_BASE_URL`, `AI_API_KEY`, `AI_AWS_REGION` | empty | Required depending on the declared provider |
| `APP_ORIGIN` | `http://localhost` | Public origin of the application |
| `EINVOICE_CREDENTIALS_KEYS` | empty | Keyring `kid:<64 hex>,kid:<64 hex>` that encrypts the credentials of the approved e-invoicing platform (PA). Without it, connecting to a PA answers that it is not configured; the API starts anyway |

## AI: declared provider (AI_PROVIDER)

AI no longer starts on the `ANTHROPIC_API_KEY` key alone, and Kessel no longer has a default model: the provider and the model are the ones you declare.

**If your instance used AI with `ANTHROPIC_API_KEY` alone**, add to your `.env`:

```
AI_PROVIDER=anthropic
KESSEL_AI_MODEL=<identifier of the model to use>
```

Without `AI_PROVIDER`, the API starts, AI is disabled and the log says: `ANTHROPIC_API_KEY est renseignée mais AI_PROVIDER est vide : l'IA est désactivée. Ajoutez AI_PROVIDER=anthropic et le modèle pour la réactiver (voir UPGRADE.md).` In English: `ANTHROPIC_API_KEY` is set but `AI_PROVIDER` is empty, so AI is disabled; add `AI_PROVIDER=anthropic` and the model to enable it again.

An incomplete configuration prevents the API from starting, with a message that names the missing variables (for example `Configuration IA incomplète : AI_PROVIDER=openai-compatible exige AI_BASE_URL. Renseignez-les, ou videz AI_PROVIDER pour désactiver l'IA.`, which means: incomplete AI configuration, `AI_PROVIDER=openai-compatible` requires `AI_BASE_URL`; set them, or empty `AI_PROVIDER` to disable AI). An unknown value of `AI_PROVIDER` is refused in the same way.

Variables required per provider (`KESSEL_AI_MODEL` is always required):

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

1. `cp .env.example .env`, then fill in the secrets.
2. **Required**: generate `PAYMENT_LINK_SECRET` with `openssl rand -base64 48` and set it in `.env` before the first start.
3. Optional: configure `SMTP_*` and `MAIL_FROM` to enable email sending.
4. `docker compose up -d`.
5. Create the first account with the installation code (see the next section).

An instance that is updated without `PAYMENT_LINK_SECRET` starts anyway, so that an existing self-hosted instance is not cut off. While the fallback to `BETTER_AUTH_SECRET` is active, the API logs an explicit warning at start: `PAYMENT_LINK_SECRET absent`. Add the variable at the next maintenance.

## Signup, onboarding and GDPR (v1.3 phase 4)

This section describes what the phase changes for the operator. The bundled legal texts are templates: have a lawyer review them before you open the instance to the public.

### Signup mode: `SIGNUP_MODE`

- **`closed` (default)**: an instance without any account prints an installation code in `docker compose logs api`. Enter it on the sign-in page to create the first account. The code changes at every API restart as long as no account exists, and stops working once the first account is created. After that, signup is closed.
- **`open`**: trial instance, open to anyone. This mode requires an SMTP server: without `SMTP_HOST`, the API refuses to start with `SIGNUP_MODE=open exige un serveur SMTP : renseignez SMTP_HOST ou passez SIGNUP_MODE=closed.` (SMTP is required in open mode: set `SMTP_HOST` or switch to `SIGNUP_MODE=closed`) and exits with a non-zero code. The default quotas are 20 AI generations and 50 PDFs per month per organisation; override them with `QUOTA_AI_PER_MONTH` and `QUOTA_PDF_PER_MONTH`.

### Existing accounts

On the first start, accounts that already exist are marked "email verified" once. At their next sign-in, an acceptance screen shows them the terms of use and the privacy policy in force.

### Resetting a password without SMTP

Without SMTP, the "Forgot password" link sends nothing. An administrator with access to the container resets the password with one command:

```bash
docker compose exec api node apps/api/dist/cli.js reset-password <email>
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
- After 20 wrong entries of the installation code (all addresses together), Kessel draws a new code and writes it to the logs again: the previous code is worth nothing. A third party can therefore make a code stale without guessing anything: if your entry is refused while the code is correct, read the last `Code d'installation` line of the API container logs and use that one. As long as the first account does not exist, the API must not be exposed to the Internet without access control.
- `BETTER_AUTH_URL` must be the public HTTPS URL: the links of the verification and reset emails are built from it.

### Security headers

The bundled `Caddyfile` sets three headers on all responses (web, API and Caddy errors), which replace those of the upstream:

- `Referrer-Policy: no-referrer`: the password reset link carries its token in the URL.
- `X-Content-Type-Options: nosniff`: the browser does not guess the type of a downloaded file (exports, portal files).
- `X-Frame-Options: DENY`: no Kessel page can be embedded in an iframe of another site. Stripe payment is not affected: it is a Stripe iframe inside our pages, not the other way round. If you want to embed a Kessel page elsewhere, replace this header with `Content-Security-Policy "frame-ancestors https://your-site.example"`.

`Strict-Transport-Security` is not set: the bundled `Caddyfile` listens on HTTP (`:80`), without TLS, and a browser ignores this header over HTTP. When you replace `:80` with your domain (Caddy then obtains the certificate and terminates TLS), add this to the `header` block:

```
Strict-Transport-Security "max-age=31536000"
```

Add it only once HTTPS is verified end to end: the browser will then refuse HTTP for this domain for one year. Behind another reverse proxy that terminates TLS, set the header on that proxy. No `Content-Security-Policy` is provided: it must allow `js.stripe.com` and depends on your deployment.

After you edit the `Caddyfile`, validate it before restarting: `docker run --rm -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2 caddy validate --config /etc/caddy/Caddyfile`.

### Legal texts

The terms of use and the privacy policy are templates. To replace them, mount a Markdown file read-only in the API container and give its path in `LEGAL_TERMS_FILE` and `LEGAL_PRIVACY_FILE`. Then change `LEGAL_TERMS_VERSION` and `LEGAL_PRIVACY_VERSION` (format `YYYY-MM-DD`): every account will have to accept the new version. Declare your processors with the `PROCESSOR_*` variables so that they appear in the privacy policy. Kessel does not set a retention period and is not legal advice: these choices are your responsibility.

Mount each file directly: a file bind mount (`./cgu.md:/legal/cgu.md:ro`), not a Docker secret directory or a Kubernetes ConfigMap. These mounts expose the file through a symbolic link (`..data/`) that leaves the directory of the designated file; Kessel refuses this case (protection against symbolic links to the outside) and the API answers 503 on the text concerned, permanently. When a text answers 503, the API logs carry a line `Texte légal indisponible : terms (ENOENT)` (legal text unavailable): the code is `ENOENT` (file missing), `EACCES` (read permission missing), `OUTSIDE_MOUNT` (symbolic link going out), `PATH_TRAVERSAL`, `NOT_A_FILE` or `TOO_LARGE` (more than 200 KB). The path never appears there.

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
- **Advisory lock and generation in progress.** The scheduled runs (monthly export, cleanup) execute under a Postgres advisory lock tied to the connection. If this connection drops, Postgres releases the lock but the task in progress is not stopped: a second instance could then take the lock and run the same pass in parallel. The status transitions of the exports are conditional in the database, but an export email can go out twice. Accepted case: Kessel assumes a single API instance per customer (see "Network and addresses").

### Variables passed by the compose file

`docker-compose.yml` now passes `STRIPE_SECRET_KEY`, `PORTAL_JWT_SECRET` and `WEBHOOK_ENCRYPTION_KEY` to the API from your `.env`, in addition to the variables of this phase. Check that they are set there before the update.
