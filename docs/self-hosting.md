# Self-hosting Kessel

This guide takes you from a blank machine to a running Kessel instance, then through the whole life of the instance: domains and HTTPS, the client portal, backups, updates and removal. Every step is a command you can copy.

Kessel runs as a Docker Compose stack: PostgreSQL, Redis, MinIO (file storage), the NestJS API, the Factur-X service, the dashboard, the client portal and Caddy as the only entry point.

Some log lines and startup errors are still written in French. They are quoted word for word in code spans, so that you can search your logs for them.

There are two ways to install:

- **Release images**: you download three files and Docker pulls the prebuilt images from `ghcr.io/assinscreedfc/kessel-*`. The images are published by the maintainer starting with the first public release. Until a release lists them, use the second way.
- **From source**: you clone the repository and Docker builds the images on your machine.

## Prerequisites

- A Linux host on `amd64` (x86_64). The images are built for `linux/amd64` only.
- Docker Engine with the Compose v2 plugin. Check both:

```bash
docker --version
docker compose version
```

- Disk: the Kessel images take about 4.3 GB (API 2.75 GB, Factur-X 1.32 GB, dashboard and portal about 100 MB each), plus PostgreSQL, MinIO, Redis and Caddy. Plan at least 15 GB of free disk before your data. This is a starting point, not a measured minimum.
- Memory: plan at least 4 GB of RAM for the whole stack. This figure has not been measured; confirm it on your own load. Building from source needs more while the API image builds.
- `openssl` to generate secrets, and `git` plus Node.js 22 if you install from source or want `scripts/init-env.mjs` to generate the secrets for you.
- Ports 80, 443 and 5174 free on the host. Caddy always publishes the three; [Troubleshooting](#troubleshooting) shows how to move them.

## Get the files

### Release images

Create an installation directory and download the three release assets of the version you want (replace `<version>` with the release tag, for example `v1.3.1`):

```bash
mkdir -p /opt/kessel && cd /opt/kessel
curl -fLO https://github.com/assinscreedFC/kessel/releases/download/<version>/docker-compose.release.yml
curl -fLO https://github.com/assinscreedFC/kessel/releases/download/<version>/kessel.env.example
curl -fLO https://github.com/assinscreedFC/kessel/releases/download/<version>/Caddyfile
```

`kessel.env.example` is the `.env.example` of the repository, published under a name without a leading dot because GitHub renames release assets that start with a dot. The commands of this guide run from this directory.

### From source

```bash
git clone https://github.com/assinscreedFC/kessel.git /opt/kessel
cd /opt/kessel
git checkout <version>
```

## Configure

All settings live in `.env`, next to the compose file. Never commit it and never share it: it holds every secret of the instance.

Do not start Kessel with `.env.example` copied as is. Its values are public (they are in the repository), and in production the API refuses to start while one of them is still in use (see [Troubleshooting](#troubleshooting)).

### With Node.js: `scripts/init-env.mjs`

From a clone of the repository, one command writes `.env` with freshly generated secrets:

```bash
node scripts/init-env.mjs
```

The script never overwrites an existing `.env` (it exits with an error instead). It prints the names of the generated variables, never their values. `--set KEY=VALUE` sets a value at the same time, and `--out <file>` writes elsewhere, for example into the directory of a release install:

```bash
node scripts/init-env.mjs --out /opt/kessel/.env \
  --set KESSEL_IMAGE_TAG=1.3.1 \
  --set BETTER_AUTH_URL=https://kessel.example.com \
  --set APP_ORIGIN=https://kessel.example.com \
  --set PORTAL_APP_URL=https://portal.example.com
```

A `--set` value is written as is: the script refuses one that contains a double quote, a `$` (Docker Compose would interpolate it) or a blank followed by `#` (read as a comment). Edit `.env` by hand for such a value.

The script generates `POSTGRES_PASSWORD` (and the matching password inside `DATABASE_URL`), `BETTER_AUTH_SECRET`, `PAYMENT_LINK_SECRET`, `MINIO_ROOT_PASSWORD` and the same value for `MINIO_SECRET_KEY`, `SIGNING_P12_PASSPHRASE`, `PORTAL_JWT_SECRET`, `WEBHOOK_ENCRYPTION_KEY` and `EINVOICE_CREDENTIALS_KEYS`. It empties `STRIPE_WEBHOOK_SECRET` and `ANTHROPIC_API_KEY`, and keeps the `STRIPE_SECRET_KEY` placeholder.

### Without Node.js: `openssl`

Copy the template (`kessel.env.example` in a release install, `.env.example` in a clone), restrict its permissions, then replace each secret with a generated value:

```bash
cp kessel.env.example .env   # in a clone: cp .env.example .env
chmod 600 .env
openssl rand -hex 16       # POSTGRES_PASSWORD, and the same value as the password inside DATABASE_URL
openssl rand -hex 32       # BETTER_AUTH_SECRET
openssl rand -base64 48    # PAYMENT_LINK_SECRET
openssl rand -base64 48    # PORTAL_JWT_SECRET
openssl rand -hex 32       # WEBHOOK_ENCRYPTION_KEY (exactly 64 hex characters)
openssl rand -hex 16       # MINIO_ROOT_PASSWORD, and the same value for MINIO_SECRET_KEY
openssl rand -hex 16       # SIGNING_P12_PASSPHRASE
```

Edit `.env` with these values, and check four points that the script would handle for you:

1. `DATABASE_URL` contains the same password as `POSTGRES_PASSWORD`: `postgresql://kessel:<POSTGRES_PASSWORD>@postgres:5432/kessel?schema=public`. If the password contains characters other than letters and digits, URL-encode it in `DATABASE_URL`; hex values need no encoding.
2. `MINIO_SECRET_KEY` equals `MINIO_ROOT_PASSWORD` (the API uses the MinIO root account unless you create a dedicated access key).
3. `STRIPE_WEBHOOK_SECRET` is empty (`STRIPE_WEBHOOK_SECRET=`) until you configure the Stripe webhook: the example value is refused.
4. `STRIPE_SECRET_KEY` keeps its placeholder if you do not use Stripe: it is required at startup but not refused.

### Public addresses

Both ways leave the public addresses on their local defaults (`http://localhost` and `http://localhost:5174`). That is enough to try Kessel on the machine itself. For a server, set them now or before you open the instance (see [Domain and HTTPS](#domain-and-https) and [Client portal](#client-portal)):

```bash
grep -E '^(BETTER_AUTH_URL|APP_ORIGIN|PORTAL_APP_URL)=' .env
```

## Start

Always pass the compose file with `-f`. A bare compose command in a source checkout also loads `docker-compose.override.yml`, the development override, which publishes the database on the host and adds development services. A release install has no `docker-compose.yml` at all.

### Release images

To pin the version, set `KESSEL_IMAGE_TAG` in `.env` (for example `KESSEL_IMAGE_TAG=1.3.1`, without the `v`). Without it, the compose file uses `latest`.

```bash
docker compose -f docker-compose.release.yml --env-file .env up -d
```

### From source

```bash
docker compose -f docker-compose.yml --env-file .env up -d --build
```

The first build takes several minutes.

### Check that it runs

The API applies the database migrations itself when its container starts. Follow its logs until the migrations have converged, then check the health route through Caddy:

```bash
docker compose -f docker-compose.release.yml --env-file .env logs -f api
```

The migration line is `[entrypoint] migrations convergees`. Stop following the logs with Ctrl+C (the stack keeps running), then:

```bash
curl -fsS http://localhost/api/health
```

The health route answers `{"status":"ok"}`. For a source install, use `-f docker-compose.yml` in the logs command.

## First account

With the default `SIGNUP_MODE=closed`, an instance without any account prints an installation code in the API logs. Read it with the logs command of the compose file you use:

```bash
docker compose -f docker-compose.release.yml --env-file .env logs api | grep "Code d'installation"
docker compose -f docker-compose.yml --env-file .env logs api | grep "Code d'installation"
```

The line reads `Kessel : aucun compte n'existe. Code d'installation : <code>. Saisissez-le pour créer le premier compte.` (no account exists yet, enter the code to create the first account). Open the dashboard (`http://localhost`, or your domain), enter the code on the sign-in page and create your account.

The code changes at every API restart while no account exists and stops working once the first account is created. After 20 wrong entries, a new code is drawn: use the last `Code d'installation` line of the logs. The code stays in clear text in the logs: restrict access to them. Do not expose the instance to the Internet without access control before the first account exists. [UPGRADE.md](../UPGRADE.md) ("Signup mode") explains the `open` mode, which requires SMTP.

## Required variables

The API checks these variables at startup and stops with a message that names the missing or invalid one. `scripts/init-env.mjs` fills every generated value; the others keep the value of `.env.example` until you change them.

| Variable | What it is | How to set it | Required |
|----------|------------|---------------|----------|
| `POSTGRES_USER`, `POSTGRES_DB` | Database role and name, read by PostgreSQL when its volume is created | Keep `kessel` | Yes |
| `POSTGRES_PASSWORD` | Password of the database role, read only when the volume is created | `openssl rand -hex 16` | Yes |
| `DATABASE_URL` | Connection string of the API; its password is `POSTGRES_PASSWORD` | `postgresql://kessel:<password>@postgres:5432/kessel?schema=public` | Yes |
| `BETTER_AUTH_SECRET` | Signs sessions and cookies, and encrypts the signing key of the assistant connectors | `openssl rand -hex 32` (32 characters minimum) | Yes |
| `BETTER_AUTH_URL` | Public URL of the dashboard; email links are built from it | `https://kessel.example.com` (must not be empty in production) | Yes |
| `PAYMENT_LINK_SECRET` | Signs invoice payment links | `openssl rand -base64 48` (32 characters minimum) | Yes at install time; an empty value falls back to `BETTER_AUTH_SECRET` with a warning |
| `PORTAL_JWT_SECRET` | Signs client portal sessions | `openssl rand -base64 48` (32 characters minimum) | Yes |
| `WEBHOOK_ENCRYPTION_KEY` | Encrypts the secrets of outgoing webhooks at rest | `openssl rand -hex 32` (exactly 64 hex characters) | Yes |
| `STRIPE_SECRET_KEY` | Stripe secret key | Your Stripe key, or keep the placeholder without Stripe | Yes |
| `STRIPE_WEBHOOK_SECRET` | Signature secret of the Stripe webhook | `stripe listen --print-secret` or the Stripe dashboard; leave empty until the webhook exists | No |
| `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` | MinIO root account, read when MinIO starts. The API never sees the password, so its startup check cannot refuse the example value: always replace it | Keep the user, `openssl rand -hex 16` for the password | Yes |
| `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY` | Credentials the API uses for MinIO | The root account (same values), or a dedicated access key | Yes |
| `MINIO_BUCKET` | Bucket of the signed documents | Keep `kessel-signed` | Yes |
| `SIGNING_P12_PATH` | Path, inside the API container, of the certificate that signs proposals | Keep `/run/secrets/kessel-signing.p12` (see [Known limitations](#known-limitations)) | Yes |
| `SIGNING_P12_PASSPHRASE` | Passphrase of that certificate | `openssl rand -hex 16` | Yes |
| `APP_ORIGIN` | Public origin used in links sent to clients | Same value as `BETTER_AUTH_URL` | No (falls back to `BETTER_AUTH_URL`) |
| `PORTAL_APP_URL` | Public URL of the client portal | `https://portal.example.com` | No (defaults to `http://localhost:5174`) |
| `KESSEL_IMAGE_TAG` | Version of the release images | `1.3.1` | No (defaults to `latest`) |
| `SMTP_HOST`, `MAIL_FROM` and the other `SMTP_*` | Outgoing email | Your SMTP provider | No: without them, emails are only logged |

The other variables (AI provider, signup mode, quotas, legal texts, processors, e-invoicing keys) are optional and described in `.env.example` and [UPGRADE.md](../UPGRADE.md).

## Domain and HTTPS

The bundled `Caddyfile` listens on plain HTTP (`:80`) for local use. For a server:

1. Point a DNS record (A or AAAA) of your domain, for example `kessel.example.com`, at the host, and open ports 80 and 443.
2. In `Caddyfile`, replace the first site address `:80` with the domain. Caddy then obtains a certificate and terminates TLS by itself.
3. In `.env`, set `BETTER_AUTH_URL=https://kessel.example.com` and `APP_ORIGIN=https://kessel.example.com`.
4. Validate the `Caddyfile`, then apply both changes:

```bash
docker run --rm -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2 caddy validate --config /etc/caddy/Caddyfile
docker compose -f docker-compose.release.yml --env-file .env up -d
docker compose -f docker-compose.release.yml --env-file .env restart caddy
```

Once HTTPS works end to end, add `Strict-Transport-Security` as described in [UPGRADE.md](../UPGRADE.md#security-headers) ("Security headers"). Never publish port 3000 of the API: only Caddy must reach it.

## Client portal

Your clients use the portal on its own origin. The second site of the `Caddyfile` (`:5174` locally) serves the portal front end and sends only `/portal/*` to the API, so the portal session cookie belongs to that origin and the dashboard routes are not reachable from it.

1. Point a second DNS record, for example `portal.example.com`, at the host.
2. In `Caddyfile`, replace `:5174` with the portal domain.
3. In `.env`, set `PORTAL_APP_URL=https://portal.example.com`. The magic links sent to your clients are built from it, so it must match the portal site of the `Caddyfile` exactly.
4. Apply the changes with the same `up -d` and `restart caddy` commands as above.

Locally, `CADDY_PORTAL_PORT` (default `5174`) is the host port of the portal origin; `CADDY_HTTP_PORT` and `CADDY_HTTPS_PORT` move ports 80 and 443 if they are taken.

## Backup and restore

Kessel makes no backup by itself. Back up three things: the database, the MinIO volume (signed documents, invoices, exports, portal files) and `.env` (without it, encrypted data cannot be read and sessions cannot be verified).

The dump, the MinIO archive and `.env` contain personal data and every secret of the instance. Store them encrypted, off the host, and restrict who can read them.

Define four variables first, in the installation directory. `MINIO_VOLUME` is `<project>_miniodata`, where the project is the name of the installation directory in lower case (`kessel` for `/opt/kessel`); the `docker volume ls` command shows it. `NEW_TAG` is used by [Update](#update).

```bash
cd /opt/kessel
COMPOSE="docker compose -f docker-compose.release.yml --env-file .env"
ENV_FILE=.env
MINIO_VOLUME=kessel_miniodata
NEW_TAG=1.3.1
docker volume ls --filter name=miniodata
```

For a source install, define `COMPOSE` on the source compose file instead; every other line stays the same:

```bash
COMPOSE="docker compose -f docker-compose.yml --env-file .env"
```

### Back up

```bash
$COMPOSE exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > kessel-db.dump
docker run --rm -v "$MINIO_VOLUME":/data alpine:3.24 tar czf - -C /data . > kessel-minio.tgz
cp "$ENV_FILE" kessel-env.backup
```

Rename the files with the date and move them off the host after each backup.

### Restore

Restoring replaces the current database and the current files. Run it from the directory that holds `kessel-db.dump` and `kessel-minio.tgz`:

```bash
$COMPOSE stop api
$COMPOSE exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
$COMPOSE exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' < kessel-db.dump
$COMPOSE up -d api
$COMPOSE stop minio
docker run --rm -i -v "$MINIO_VOLUME":/data alpine:3.24 sh -c 'find /data -mindepth 1 -delete && tar xzf - -C /data' < kessel-minio.tgz
$COMPOSE start minio
```

To check the restored database, count the applied migrations before the backup and after the restore; both numbers must be equal:

```bash
$COMPOSE exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select count(*) from \"_prisma_migrations\""'
```

Restore with the `.env` of the backup: the secrets in it must be the ones that wrote the data.

### Tested by the release smoke

`scripts/release-smoke.sh` starts the release images from scratch and then runs the command lines of this section and of [Update](#update) word for word, on the same variables (`tests/public-docs.spec.ts` fails if a line of this guide is missing from the script). It ran:

- the database backup with `pg_dump -Fc`, and the restore into a recreated database, with the migration count unchanged;
- the MinIO volume backup and restore, with the bucket present afterwards;
- the image tag update with `up -d`, with every Kessel container recreated on the new tag.

It did not run, so these steps are untested:

- pulling published images (the smoke uses images built locally);
- an upgrade between two different released versions (the drill moved from `1.3.0` to `latest`, the same build, because no second release exists yet);
- the update of a source install, and a restore on another host.

## Update

Read [UPGRADE.md](../UPGRADE.md) for the version you install before you update. Back up first, set the new version, then start the stack again. The API applies the new migrations when its container starts.

In the shell where you defined the variables of [Backup and restore](#backup-and-restore), set `NEW_TAG` to the new version (without the `v`), then:

```bash
$COMPOSE exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > kessel-db.dump
grep -q '^KESSEL_IMAGE_TAG=' "$ENV_FILE" && sed -i "s/^KESSEL_IMAGE_TAG=.*/KESSEL_IMAGE_TAG=$NEW_TAG/" "$ENV_FILE" || echo "KESSEL_IMAGE_TAG=$NEW_TAG" >> "$ENV_FILE"
$COMPOSE pull  # untested by the release smoke
$COMPOSE up -d
curl -fsS http://localhost/api/health
```

For a source install, check out the new tag and rebuild instead of changing `KESSEL_IMAGE_TAG`:

```bash
$COMPOSE exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > kessel-db.dump
git fetch --tags
git checkout <version>
$COMPOSE up -d --build  # untested by the release smoke
```

If the API does not start after an update, read its logs. Exit code 2 means the database differs from the expected schema and nothing was written ([UPGRADE.md](../UPGRADE.md#upgrading-a-v12-instance)); exit code 3 means a setting is missing, invalid or still an example value ([UPGRADE.md](../UPGRADE.md#exit-code-3-invalid-configuration), and [Troubleshooting](#troubleshooting) below).

## Uninstall

Stop and remove the containers, keeping the data volumes:

```bash
docker compose -f docker-compose.release.yml --env-file .env down
```

To delete everything, including the database and every stored file, add `-v`. This cannot be undone: back up first if you might need the data.

```bash
docker compose -f docker-compose.release.yml --env-file .env down -v
```

For a source install, use `-f docker-compose.yml` in both commands. Then remove the installation directory and, if you want, the images (`docker image ls | grep kessel`).

## Known limitations

- **Stripe card payment in the dashboard.** The prebuilt dashboard image is built without a Stripe publishable key. To accept cards in the dashboard, install from source and build the dashboard image with your key: `docker compose -f docker-compose.yml --env-file .env build --build-arg VITE_STRIPE_PUBLISHABLE_KEY=pk_live_... web`, then start the stack without `--build`. The compose file passes no build argument to `web`, so every later `up -d --build` rebuilds the dashboard without the key: run the build command again after each one.
- **Proposal signature certificate.** Neither compose file mounts a signing certificate at `SIGNING_P12_PATH`. Until one is mounted, signing a proposal on its public page answers 503 and the rest of the application works. Create the `.p12` with the `openssl` commands of `.env.example` (with `SIGNING_P12_PASSPHRASE` as its passphrase) and mount it read-only in the `api` service, for example with the volume line `./kessel-signing.p12:/run/secrets/kessel-signing.p12:ro`. This mount is not covered by the release smoke.
- **Architecture.** Images exist for `linux/amd64` only.
- **Image size.** The API image is about 2.75 GB (Chromium is included to render PDFs), the Factur-X image about 1.32 GB.
- **Redis licence.** The compose files pull the upstream `redis:7` image (Redis 7.4), whose licence is RSALv2 or SSPLv1, not an OSI open source licence. Kessel does not redistribute it, and the API does not read Redis today.
- **One API instance per customer.** Scheduled tasks and the signup rate limit assume a single API container. Do not scale the `api` service.
- **Published images.** Images are published starting with the first public release. Before that, install from source.

## Troubleshooting

**The API stops at startup with exit code 3 and names example secrets.** The log line starts with `Secrets d'exemple refusés en production :` followed by the names of the variables (never their values). These values are public. Generate new ones with the `openssl` commands of [Configure](#configure), or run `node scripts/init-env.mjs --out <file>` and copy the new values. On an instance that already holds data, read the rotation notes of [UPGRADE.md](../UPGRADE.md#example-secrets-refused-in-production) first: some secrets protect stored data.

**The API names a missing or invalid variable.** Check the variable in `.env` against [Required variables](#required-variables), then start the stack again.

**The database refuses the password.** PostgreSQL reads `POSTGRES_PASSWORD` only when its volume is created. Changing it in `.env` afterwards does not change the role: follow the database password rotation of [UPGRADE.md](../UPGRADE.md#example-secrets-refused-in-production).

**The installation code is refused.** After 20 wrong entries, a new code is drawn. Read the last `Code d'installation` line of the API logs.

**Port 80, 443 or 5174 is already taken.** Set `CADDY_HTTP_PORT`, `CADDY_HTTPS_PORT` or `CADDY_PORTAL_PORT` in `.env`, and update `BETTER_AUTH_URL`, `APP_ORIGIN` and `PORTAL_APP_URL` to the new ports.
