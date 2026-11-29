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
- Ports 80 and 443 free on the host (and 5174 if you keep the local portal origin).

## Get the files

### Release images

Create an installation directory and download the three release assets of the version you want (replace `<version>` with the release tag, for example `v1.3.1`):

```bash
mkdir -p /opt/kessel && cd /opt/kessel
curl -fLO https://github.com/assinscreedFC/kessel/releases/download/<version>/docker-compose.release.yml
curl -fLO https://github.com/assinscreedFC/kessel/releases/download/<version>/.env.example
curl -fLO https://github.com/assinscreedFC/kessel/releases/download/<version>/Caddyfile
```

The commands of this guide run from this directory.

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
  --set KESSEL_IMAGE_TAG=<version without the v, for example 1.3.1> \
  --set BETTER_AUTH_URL=https://kessel.example.com \
  --set APP_ORIGIN=https://kessel.example.com \
  --set PORTAL_APP_URL=https://portal.example.com
```

The script generates `POSTGRES_PASSWORD` (and the matching password inside `DATABASE_URL`), `BETTER_AUTH_SECRET`, `PAYMENT_LINK_SECRET`, `MINIO_ROOT_PASSWORD` and the same value for `MINIO_SECRET_KEY`, `SIGNING_P12_PASSPHRASE`, `PORTAL_JWT_SECRET`, `WEBHOOK_ENCRYPTION_KEY` and `EINVOICE_CREDENTIALS_KEYS`. It empties `STRIPE_WEBHOOK_SECRET` and `ANTHROPIC_API_KEY`, and keeps the `STRIPE_SECRET_KEY` placeholder.

### Without Node.js: `openssl`

Copy the template, restrict its permissions, then replace each secret with a generated value:

```bash
cp .env.example .env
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
curl -fsS http://localhost/api/health
```

The migration line is `[entrypoint] migrations convergees` and the health route answers `{"status":"ok"}`. For a source install, use `-f docker-compose.yml` in the first command.

## First account

With the default `SIGNUP_MODE=closed`, an instance without any account prints an installation code in the API logs. Read it with the logs command of the compose file you use:

```bash
docker compose -f docker-compose.release.yml --env-file .env logs api | grep "Code d'installation"
docker compose -f docker-compose.yml --env-file .env logs api | grep "Code d'installation"
```

The line reads `Kessel : aucun compte n'existe. Code d'installation : <code>. Saisissez-le pour créer le premier compte.` (no account exists yet, enter the code to create the first account). Open the dashboard (`http://localhost`, or your domain), enter the code on the sign-in page and create your account.

The code changes at every API restart while no account exists and stops working once the first account is created. After 20 wrong entries, a new code is drawn: use the last `Code d'installation` line of the logs. The code stays in clear text in the logs: restrict access to them. Do not expose the instance to the Internet without access control before the first account exists. [UPGRADE.md](../UPGRADE.md) ("Signup mode") explains the `open` mode, which requires SMTP.
