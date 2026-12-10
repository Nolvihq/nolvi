# Self-hosting Nolvi

This guide takes you from a blank machine to a running Nolvi instance, then through the whole life of the instance: domains and HTTPS, the client portal, backups, updates and removal. Every step is a command you can copy.

Nolvi runs as a Docker Compose stack: PostgreSQL, MinIO (file storage), the NestJS API, the Factur-X service, the dashboard, the client portal and Caddy as the only entry point.

Some log lines and startup errors are still written in French. They are quoted word for word in code spans, so that you can search your logs for them.

There are three ways to install:

- **Release images**: you download three files and Docker pulls the prebuilt images from `ghcr.io/nolvihq/nolvi-*`.
- **From source**: you clone the repository and Docker builds the images on your machine.
- **Without Docker**: you download prebuilt release artefacts and run them natively, see [Installing without Docker: release artefacts](#installing-without-docker-release-artefacts).

## Prerequisites

- A Linux host on `amd64` (x86_64). The images are built for `linux/amd64` only.
- Docker Engine with the Compose v2 plugin. Check both:

```bash
docker --version
docker compose version
```

- Disk: the Nolvi images take about 4.3 GB (API 2.75 GB, Factur-X 1.32 GB, dashboard and portal about 100 MB each), plus PostgreSQL, MinIO and Caddy. Plan at least 15 GB of free disk before your data. This is a starting point, not a measured minimum.
- Memory: plan at least 4 GB of RAM for the whole stack. This figure has not been measured; confirm it on your own load. Building from source needs more while the API image builds.
- `openssl` to generate secrets, and `git` plus Node.js 22 if you install from source or want `scripts/init-env.mjs` to generate the secrets for you.
- Ports 80, 443 and 5174 free on the host. Caddy always publishes the three; [Troubleshooting](#troubleshooting) shows how to move them.

## Get the files

### Release images

Create an installation directory and download the three release assets of the version you want (replace `<version>` with the release tag, for example `v1.3.1`):

```bash
mkdir -p /opt/nolvi && cd /opt/nolvi
curl -fLO https://github.com/nolvihq/nolvi/releases/download/<version>/docker-compose.release.yml
curl -fLO https://github.com/nolvihq/nolvi/releases/download/<version>/nolvi.env.example
curl -fLO https://github.com/nolvihq/nolvi/releases/download/<version>/Caddyfile
```

`nolvi.env.example` is the `.env.example` of the repository, published under a name without a leading dot because GitHub renames release assets that start with a dot. The commands of this guide run from this directory.

### From source

```bash
git clone https://github.com/nolvihq/nolvi.git /opt/nolvi
cd /opt/nolvi
git checkout <version>
```

## Configure

All settings live in `.env`, next to the compose file. Never commit it and never share it: it holds every secret of the instance.

Do not start Nolvi with `.env.example` copied as is. Its values are public (they are in the repository), and in production the API refuses to start while one of them is still in use (see [Troubleshooting](#troubleshooting)).

### With Node.js: `scripts/init-env.mjs`

From a clone of the repository, one command writes `.env` with freshly generated secrets:

```bash
node scripts/init-env.mjs
```

The script never overwrites an existing `.env` (it exits with an error instead). It prints the names of the generated variables, never their values. `--set KEY=VALUE` sets a value at the same time, and `--out <file>` writes elsewhere, for example into the directory of a release install:

```bash
node scripts/init-env.mjs --out /opt/nolvi/.env \
  --set NOLVI_IMAGE_TAG=1.4.0 \
  --set BETTER_AUTH_URL=https://nolvi.example.com \
  --set APP_ORIGIN=https://nolvi.example.com \
  --set PORTAL_APP_URL=https://portal.example.com
```

A `--set` value is written as is: the script refuses one that contains a double quote, a `$` (Docker Compose would interpolate it) or a blank followed by `#` (read as a comment). Edit `.env` by hand for such a value.

The script generates `POSTGRES_PASSWORD` (and the matching password inside `DATABASE_URL`), `BETTER_AUTH_SECRET`, `PAYMENT_LINK_SECRET`, `MINIO_ROOT_PASSWORD` and the same value for `MINIO_SECRET_KEY`, `SIGNING_P12_PASSPHRASE`, `PORTAL_JWT_SECRET`, `WEBHOOK_ENCRYPTION_KEY` and `EINVOICE_CREDENTIALS_KEYS`. It empties `STRIPE_WEBHOOK_SECRET` and `ANTHROPIC_API_KEY`, and keeps the `STRIPE_SECRET_KEY` placeholder.

### Without Node.js: `openssl`

Copy the template (`nolvi.env.example` in a release install, `.env.example` in a clone), restrict its permissions, then replace each secret with a generated value:

```bash
cp nolvi.env.example .env   # in a clone: cp .env.example .env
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

1. `DATABASE_URL` contains the same password as `POSTGRES_PASSWORD`: `postgresql://nolvi:<POSTGRES_PASSWORD>@postgres:5432/nolvi?schema=public`. If the password contains characters other than letters and digits, URL-encode it in `DATABASE_URL`; hex values need no encoding.
2. `MINIO_SECRET_KEY` equals `MINIO_ROOT_PASSWORD` (the API uses the MinIO root account unless you create a dedicated access key).
3. `STRIPE_WEBHOOK_SECRET` is empty (`STRIPE_WEBHOOK_SECRET=`) until you configure the Stripe webhook: the example value is refused.
4. `STRIPE_SECRET_KEY` keeps its placeholder if you do not use Stripe: it is required at startup but not refused.

### Public addresses

Both ways leave the public addresses on their local defaults (`http://localhost` and `http://localhost:5174`). That is enough to try Nolvi on the machine itself. For a server, set them now or before you open the instance (see [Domain and HTTPS](#domain-and-https) and [Client portal](#client-portal)):

```bash
grep -E '^(BETTER_AUTH_URL|APP_ORIGIN|PORTAL_APP_URL)=' .env
```

## Start

Always pass the compose file with `-f`. A bare compose command in a source checkout also loads `docker-compose.override.yml`, the development override, which publishes the database on the host and adds development services. A release install has no `docker-compose.yml` at all.

### Release images

To pin the version, set `NOLVI_IMAGE_TAG` in `.env` (for example `NOLVI_IMAGE_TAG=1.4.0`, without the `v`). Without it, the compose file uses `latest`.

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

The line reads `Nolvi : aucun compte n'existe. Code d'installation : <code>. Saisissez-le pour créer le premier compte.` (no account exists yet, enter the code to create the first account). Open the dashboard (`http://localhost`, or your domain), enter the code on the sign-in page and create your account.

The code changes at every API restart while no account exists and stops working once the first account is created. After 20 wrong entries, a new code is drawn: use the last `Code d'installation` line of the logs. The code stays in clear text in the logs: restrict access to them. Do not expose the instance to the Internet without access control before the first account exists. [UPGRADE.md](../UPGRADE.md) ("Signup mode") explains the `open` mode, which requires SMTP.

## Required variables

The API checks these variables at startup and stops with a message that names the missing or invalid one. `scripts/init-env.mjs` fills every generated value; the others keep the value of `.env.example` until you change them.

| Variable | What it is | How to set it | Required |
|----------|------------|---------------|----------|
| `POSTGRES_USER`, `POSTGRES_DB` | Database role and name, read by PostgreSQL when its volume is created | Keep `nolvi` | Yes |
| `POSTGRES_PASSWORD` | Password of the database role, read only when the volume is created | `openssl rand -hex 16` | Yes |
| `DATABASE_URL` | Connection string of the API; its password is `POSTGRES_PASSWORD` | `postgresql://nolvi:<password>@postgres:5432/nolvi?schema=public` | Yes |
| `BETTER_AUTH_SECRET` | Signs sessions and cookies, and encrypts the signing key of the assistant connectors | `openssl rand -hex 32` (32 characters minimum) | Yes |
| `BETTER_AUTH_URL` | Public URL of the dashboard; email links are built from it | `https://nolvi.example.com` (must not be empty in production) | Yes |
| `PAYMENT_LINK_SECRET` | Signs invoice payment links | `openssl rand -base64 48` (32 characters minimum) | Yes at install time; an empty value falls back to `BETTER_AUTH_SECRET` with a warning |
| `PORTAL_JWT_SECRET` | Signs client portal sessions | `openssl rand -base64 48` (32 characters minimum) | Yes |
| `WEBHOOK_ENCRYPTION_KEY` | Encrypts the secrets of outgoing webhooks at rest | `openssl rand -hex 32` (exactly 64 hex characters) | Yes |
| `STRIPE_SECRET_KEY` | Stripe secret key | Your Stripe key, or keep the placeholder without Stripe | Yes |
| `STRIPE_WEBHOOK_SECRET` | Signature secret of the Stripe webhook | `stripe listen --print-secret` or the Stripe dashboard; leave empty until the webhook exists | No |
| `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` | MinIO root account, read when MinIO starts. The API never sees the password, so its startup check cannot refuse the example value: always replace it | Keep the user, `openssl rand -hex 16` for the password | Yes |
| `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY` | Credentials the API uses for MinIO | The root account (same values), or a dedicated access key | Yes |
| `MINIO_BUCKET` | Bucket of the signed documents | Keep `nolvi-signed` | Yes |
| `STORAGE_DRIVER` | Where files are stored: `s3` (MinIO or any S3-compatible service) or `local` (disk of the API host). See [File storage](#file-storage) | Leave empty (means `s3`); the compose stack always uses MinIO | No (defaults to `s3`) |
| `STORAGE_LOCAL_DIR` | Root directory of the `local` driver | Absolute path, for example `/var/lib/nolvi/storage` | Only when `STORAGE_DRIVER=local` |
| `STORAGE_LOCAL_MIN_FREE_BYTES` | Free space, in bytes, the `local` driver keeps on the partition of `STORAGE_LOCAL_DIR`. Below it, uploads are refused (HTTP 507) | Leave empty for 1 GiB (`1073741824`); `0` turns the check off | No (defaults to 1 GiB) |
| `SIGNING_P12_PATH` | Path, inside the API container, of the certificate that signs proposals | Keep `/run/secrets/nolvi-signing.p12` (see [Known limitations](#known-limitations)) | Yes |
| `SIGNING_P12_PASSPHRASE` | Passphrase of that certificate | `openssl rand -hex 16` | Yes |
| `APP_ORIGIN` | Public origin used in links sent to clients | Same value as `BETTER_AUTH_URL` | No (falls back to `BETTER_AUTH_URL`) |
| `PORTAL_APP_URL` | Public URL of the client portal | `https://portal.example.com` | No (defaults to `http://localhost:5174`) |
| `NOLVI_IMAGE_TAG` | Version of the release images | `1.4.0` | No (defaults to `latest`) |
| `SMTP_HOST`, `MAIL_FROM` and the other `SMTP_*` | Outgoing email | Your SMTP provider | No: without them, emails are only logged |

`MINIO_ACCESS_KEY` and `MINIO_SECRET_KEY` are required in `s3` mode only: with `STORAGE_DRIVER=local` the API starts without them.

The other variables (AI provider, signup mode, quotas, legal texts, processors, e-invoicing keys) are optional and described in `.env.example` and [UPGRADE.md](../UPGRADE.md).

## File storage

Signed proposals, invoices, e-invoicing copies, data exports and the files shared with clients on the portal go through one storage layer with two drivers, chosen by `STORAGE_DRIVER`:

- `s3` (the default, also when the variable is empty): MinIO or any S3-compatible service. The Docker Compose stack runs MinIO, passes the `MINIO_*` variables to the API and does not pass `STORAGE_DRIVER`, so a compose instance keeps this driver and needs no change. The API refuses to start in this mode without `MINIO_ACCESS_KEY` and `MINIO_SECRET_KEY`.
- `local`: files are kept on the disk of the host that runs the API, under `STORAGE_LOCAL_DIR`. It is meant for installs without MinIO, such as a native package. The variable must be an absolute path, and the API refuses to start without it.

With the `local` driver:

- The directory must be owned by the user that runs the API. The API creates `signed`, `portal` and `.tmp` inside it with mode `0700`, and writes every file with mode `0600`. It never touches the mode of `STORAGE_LOCAL_DIR` itself.
- Writes are atomic: a file is written in `.tmp`, then renamed, so a crash leaves no half-written document. Leftovers older than one hour in `.tmp` are deleted at startup.
- Run one API process per directory. The driver does not lock files between processes.
- Put `STORAGE_LOCAL_DIR` on a dedicated partition or volume. The API only limits each portal file to 25 MB and has no per-organization quota, so anyone allowed to upload could otherwise fill the disk shared with the database and the system.
- Free-space guard: before each write the API checks the free space of the partition and refuses the upload with HTTP 507 when less than `STORAGE_LOCAL_MIN_FREE_BYTES` (1 GiB by default, `0` disables the check) would remain. Streamed writes of unknown size, such as data exports, are checked before they start and again every 8 MiB, and are aborted and cleaned up when the threshold is crossed. Simultaneous uploads can pass the check together, so keep the threshold well above the size of a few files. Monitor the volume as well: this guard limits the damage, it does not replace an alert.
- Portal clients download their files through the API, at `/portal/files/<id>/download`, with the portal session cookie. The reverse proxy of the portal origin must therefore route `/portal/*` to the API, as the bundled `Caddyfile` does. In `s3` mode the portal links to short-lived MinIO addresses instead.

## Domain and HTTPS

The bundled `Caddyfile` listens on plain HTTP (`:80`) for local use. For a server:

1. Point a DNS record (A or AAAA) of your domain, for example `nolvi.example.com`, at the host, and open ports 80 and 443.
2. In `Caddyfile`, replace the first site address `:80` with the domain. Caddy then obtains a certificate and terminates TLS by itself.
3. In `.env`, set `BETTER_AUTH_URL=https://nolvi.example.com` and `APP_ORIGIN=https://nolvi.example.com`.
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

## Single sign-on (OIDC)

Members can sign in with your own OpenID Connect identity provider (Authentik, Authelia or any provider that follows the standard). Password sign-in stays available. An organization has one provider, only its owner can set it up, and only members of that organization can use it. SAML is not available in this edition.

Setting it up takes six steps:

1. The owner opens **Settings > Single sign-on** and chooses a provider ID: 3 to 32 characters, lowercase letters, digits and hyphens. The ID cannot be changed later.
2. You, as the operator, add the origin of the identity provider (scheme, host and port, no path, for example `https://auth.example.com`) to `BETTER_AUTH_TRUSTED_ORIGINS` in `.env`, then restart the API:

   ```bash
   docker compose -f docker-compose.release.yml --env-file .env up -d
   ```

   For a source install, use `-f docker-compose.yml`. List only the identity provider of the organization: every origin in this variable is also trusted for CSRF checks, so never add a wildcard, a public service or an origin you do not control. If the origin is not listed, Nolvi refuses to read the provider configuration and the settings page answers "This instance is not allowed to reach this provider". If you run your own compose file, pass the variable to the `api` service (see [UPGRADE.md](../UPGRADE.md#single-sign-on-oidc)).
3. Create the client on the identity provider side: see [Authentik](#authentik) and [Authelia](#authelia) below.
4. The owner fills in the issuer URL, the client ID, the client secret and the allowed email domains. The **Trust the identity provider's email** box sits next to the domains and stays unchecked unless your provider cannot send `email_verified` (see [Who can sign in](#who-can-sign-in)). The owner then saves. The page shows the redirect URI, `https://<host>/api/auth/sso/callback/<provider-id>`, where `<host>` is the public address of Nolvi (`BETTER_AUTH_URL`). Copy the exact value from the page into the identity provider.
5. The owner proves the allowed domains: the settings page shows a DNS TXT record for each domain. Publish them in the DNS zones, then click **Verify**. Until this succeeds, nobody can sign in with SSO. See [Verify the domains](#verify-the-domains).
6. A member opens the sign-in page and chooses **Sign in with SSO**. When the instance has more than one provider, the page asks for the provider ID instead.

The issuer URL and the provider ID are read only once the provider is saved. To change either, delete the provider and create it again.

### Authentik

Follow the [Authentik OAuth2/OpenID provider documentation](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/) for the screens. What Nolvi needs:

1. Create an OAuth2/OpenID provider and an application that uses it. Set the client type to confidential.
2. Add the redirect URI shown on the Nolvi settings page, with the matching mode set to strict. Authentik compares it character by character.
3. Select a signing key (a certificate and its private key, RS256). Without one, Authentik signs tokens with HS256 and publishes no key, and Nolvi answers "The provider publishes no signing key".
4. Keep the scopes `openid`, `email` and `profile`.
5. In Nolvi, set the issuer to the "OpenID Configuration Issuer" value of the provider, copied exactly, trailing slash included (it looks like `https://auth.example.com/application/o/nolvi/`). Nolvi compares it character by character with the issuer in the tokens. Add the origin, `https://auth.example.com`, to `BETTER_AUTH_TRUSTED_ORIGINS` first, as in the setup steps above.

Nolvi requires the `email_verified` claim of the ID token to be true, unless the owner checks **Trust the identity provider's email** on the settings page. Since authentik 2025.10, the `email` scope returns `email_verified` as false by default. Before that version it always returned true, even for addresses nobody had verified (see [Email scope verification](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/#email-scope-verification) in the Authentik documentation). With the default mapping, every SSO sign-in is refused with the reason `sso_email_unverified`. There are two fixes:

- Replace the default email scope mapping of the provider with your own. Under **Customization > Property Mappings**, create a **Scope Mapping** with the scope name `email`, then select it instead of the default one in the **Scopes** field of the provider. If your users cannot change their own address and you consider every address verified, the expression is:

  ```python
  return {
      "email": request.user.email,
      "email_verified": True,
  }
  ```

  This asserts that every current address is verified. Do not use it if an address can be edited or left unverified. The [Authentik guide to verifying email addresses](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/verify-email-address/) shows how to store a verification attribute and return it instead.
- Or check **Trust the identity provider's email** in Nolvi. Nolvi then accepts the address without looking at `email_verified`. Check the box only if you control the addresses that Authentik issues.

### Authelia

Authelia must have its OpenID Connect provider enabled: see the [Authelia client configuration reference](https://www.authelia.com/configuration/identity-providers/openid-connect/clients/) and the [OpenID Connect introduction](https://www.authelia.com/integration/openid-connect/introduction/). Generate a client secret and its hash:

```bash
authelia crypto hash generate pbkdf2 --variant sha512 --random --random.length 72 --random.charset rfc3986
```

The command prints the random secret and its `$pbkdf2-sha512$...` digest. Authelia keeps only the digest. Nolvi receives the plain secret, so paste the plain value into the settings page. Then add one client under `identity_providers.oidc.clients`:

```yaml
identity_providers:
  oidc:
    clients:
      - client_id: nolvi
        client_name: Nolvi
        client_secret: '$pbkdf2-sha512$310000$...'
        public: false
        authorization_policy: two_factor
        redirect_uris:
          - https://nolvi.example.com/api/auth/sso/callback/acme
        scopes:
          - openid
          - email
          - profile
        require_pkce: true
        pkce_challenge_method: S256
        token_endpoint_auth_method: client_secret_basic
```

- `redirect_uris` must hold the exact URI shown on the Nolvi settings page. Authelia is case sensitive.
- Keep `require_pkce: true` and `pkce_challenge_method: S256`. Nolvi always sends a PKCE challenge, and Authelia does not require one by default.
- By default, Authelia puts `email` and `email_verified` in the UserInfo endpoint only, not in the ID token (see the [Authelia claims reference](https://www.authelia.com/integration/openid-connect/openid-connect-1.0-claims/)). Nolvi reads the ID token, so without more configuration the claim is missing and the sign-in is refused with the reason `sso_email_unverified`. Either add a claims policy that puts these claims in the ID token and assign it to the client:

  ```yaml
  identity_providers:
    oidc:
      claims_policies:
        nolvi:
          id_token: ['email', 'email_verified']
      clients:
        - client_id: nolvi
          claims_policy: nolvi
  ```

  The Authelia documentation calls this option a break-glass measure and offers it on a best-effort basis. It also states that Authelia assumes `email_verified` is true for the time being, so the claim does not prove that a person verified the address. Or check **Trust the identity provider's email** in Nolvi, which has the same effect for the owner without changing Authelia.
- In Nolvi, the issuer is the root URL of Authelia, without a trailing slash, for example `https://auth.example.com`. Add that origin to `BETTER_AUTH_TRUSTED_ORIGINS` first. This also covers an Authelia on a private network address (for example a `.lan` name): Nolvi only reaches it when its origin is listed.

### Verify the domains

An SSO sign-in links an existing account, or creates one, only for addresses on the allowed domains of the provider. Before it trusts those domains, Nolvi asks the owner to prove that they control the DNS zone of each one.

The settings page shows what to publish:

- Type: `TXT`.
- Name: `_nolvi-sso-<provider-id>.<domain>`, one per allowed domain. For the provider `acme` and the domain `example.com`, the name is `_nolvi-sso-acme.example.com`.
- Value: copy it from the settings page. It is the same for every domain of the provider.

Some DNS panels want the host relative to the zone. In the zone `example.com`, the host is then `_nolvi-sso-acme`. Check that the record answers before you click **Verify**:

```bash
dig +short TXT _nolvi-sso-acme.example.com
```

Every listed domain needs its record. When one does not answer, the page names the first domain that failed, and nothing is verified. DNS propagation can take a few minutes.

- The proof belongs to the provider, not to each domain: one value and one verified status cover all the listed domains.
- The value stays valid for 7 days (the pinned version of the SSO plugin). After that the page shows a new value, and the records must hold the new one.
- Once the domains are verified, you may remove the records. Nolvi does not check them again.
- Adding, removing or renaming a domain asks for a new proof, and SSO sign-in is refused until it is made. Reordering the same domains, or changing their case, does not. If the value expired in the meantime, update every record with the new value.
- Before the proof, SSO sign-in is refused for everyone, existing members and new accounts alike. The sign-in page does not offer SSO for an unverified provider. A sign-in started before the proof was removed (for example, the owner added a domain meanwhile) comes back to the sign-in page with the same generic error as any refused SSO sign-in. Password sign-in is not affected.
- A provider without a verification status counts as unverified, and the owner verifies it from the same settings page.

### Who can sign in

- An address is accepted only once the owner has verified the domains of the provider (see [Verify the domains](#verify-the-domains)).
- An existing member signs in if the domain of their email address is in the allowed domains of the provider. Their account is linked on the first SSO sign-in and keeps its password.
- An address is accepted only when the identity provider declares it verified: the `email_verified` claim of the ID token must be `true`. If the ID token also carries an `email` claim, it must be the same address. The owner can turn this check off for one provider with **Trust the identity provider's email**. Check the box only if the provider does not send `email_verified` and you control the addresses it issues, because Nolvi then trusts whatever address the provider returns, and that address is what links an SSO identity to an existing account or creates a new one.
- Nobody from another organization can sign in through the provider, whatever the email address. A person who is a member of more than one organization is refused as well: an account is expected to belong to a single organization.
- A member is tied to the identity of the first SSO sign-in (the `sub` claim of the identity provider). A later sign-in with the same email address but another identity is refused, so a reassigned or edited address cannot take over the account. To bind a member to a new identity (for example after a migration of the identity provider), delete the provider and create it again: the links are removed with it.
- Every refused SSO sign-in sends the browser back to the sign-in page with the same generic error, whatever the reason. The precise reason is written to the API log as a warning with a reason code, without the email address: `sso_not_a_member`, `sso_domain_not_allowed`, `sso_domain_unverified` (the domains are not proven yet), `sso_email_missing`, `sso_email_unverified`, `sso_jit_disabled`, `sso_jit_role_invalid`, `sso_identity_conflict`, `sso_multi_org_member` or `sso_membership_refused`. A sign-in started before the proof was removed comes back with the generic error but writes no reason: the identity provider configuration changed during the sign-in.
- Just-in-time accounts are off by default. When the owner turns them on, a person who has no account yet and authenticates with an address on an allowed domain gets an account in the organization, as viewer by default or as member, never as owner. This is not subject to `SIGNUP_MODE`: it works even when signup is closed on the instance. Turning it on is an open invitation to everyone who can authenticate with that domain, so use a narrow domain list.
- Members created this way have no password. They can set one with "Forgot password", which needs SMTP (see [Required variables](#required-variables)).
- Deleting the provider signs out every member who used it, password sessions included. They keep their membership and sign in with their password afterwards.
- Deleting an organization also signs out the members who have no other organization, such as just-in-time accounts.
- Sign-in and callback requests are limited to 20 per minute and per IP address in production.

The client secret is stored in clear text in the database, next to the provider settings. It is never shown again or written to the logs, but a database dump contains it: treat backups as sensitive (see [UPGRADE.md](../UPGRADE.md#single-sign-on-oidc) and [Backup and restore](#backup-and-restore)).

## Backup and restore

Nolvi makes no backup by itself. Back up three things: the database, the MinIO volume (signed documents, invoices, exports, portal files) and `.env` (without it, encrypted data cannot be read and sessions cannot be verified).

The dump, the MinIO archive and `.env` contain personal data and every secret of the instance. Store them encrypted, off the host, and restrict who can read them.

Define four variables first, in the installation directory. `MINIO_VOLUME` is `<project>_miniodata`, where the project is the name of the installation directory in lower case (`nolvi` for `/opt/nolvi`); the `docker volume ls` command shows it. `NEW_TAG` is used by [Update](#update).

```bash
cd /opt/nolvi
COMPOSE="docker compose -f docker-compose.release.yml --env-file .env"
ENV_FILE=.env
MINIO_VOLUME=nolvi_miniodata
NEW_TAG=1.3.1
docker volume ls --filter name=miniodata
```

For a source install, define `COMPOSE` on the source compose file instead; every other line stays the same:

```bash
COMPOSE="docker compose -f docker-compose.yml --env-file .env"
```

### Back up

```bash
$COMPOSE exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > nolvi-db.dump
docker run --rm -v "$MINIO_VOLUME":/data alpine:3.24 tar czf - -C /data . > nolvi-minio.tgz
cp "$ENV_FILE" nolvi-env.backup
```

Rename the files with the date and move them off the host after each backup.

Without MinIO (`STORAGE_DRIVER=local`), back up the directory `STORAGE_LOCAL_DIR` instead of the MinIO volume. Stop the API first, or accept that a file written during the copy may be missing from it.

```bash
tar czf nolvi-storage.tgz -C /var/lib/nolvi/storage .
```

To restore it, extract the archive into the empty directory as the user that runs the API. Keep the modes (`0700` for directories, `0600` for files): the API repairs only the three top-level subdirectories at startup, not what is inside them.

```bash
tar xzf nolvi-storage.tgz -C /var/lib/nolvi/storage
```

### Restore

Restoring replaces the current database and the current files. Run it from the directory that holds `nolvi-db.dump` and `nolvi-minio.tgz`:

```bash
$COMPOSE stop api
$COMPOSE exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
$COMPOSE exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' < nolvi-db.dump
$COMPOSE up -d api
$COMPOSE stop minio
docker run --rm -i -v "$MINIO_VOLUME":/data alpine:3.24 sh -c 'find /data -mindepth 1 -delete && tar xzf - -C /data' < nolvi-minio.tgz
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
- the image tag update with `up -d`, with every Nolvi container recreated on the new tag.

It did not run, so these steps are untested:

- pulling published images (the smoke uses images built locally);
- an upgrade between two different released versions (the drill moved from `1.3.0` to `latest`, the same build, because no second release exists yet);
- the update of a source install, and a restore on another host.

## Update

Read [UPGRADE.md](../UPGRADE.md) for the version you install before you update. Back up first, set the new version, then start the stack again. The API applies the new migrations when its container starts.

In the shell where you defined the variables of [Backup and restore](#backup-and-restore), set `NEW_TAG` to the new version (without the `v`), then:

```bash
$COMPOSE exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > nolvi-db.dump
grep -q '^NOLVI_IMAGE_TAG=' "$ENV_FILE" && sed -i "s/^NOLVI_IMAGE_TAG=.*/NOLVI_IMAGE_TAG=$NEW_TAG/" "$ENV_FILE" || echo "NOLVI_IMAGE_TAG=$NEW_TAG" >> "$ENV_FILE"
$COMPOSE pull  # untested by the release smoke
$COMPOSE up -d
curl -fsS http://localhost/api/health
```

For a source install, check out the new tag and rebuild instead of changing `NOLVI_IMAGE_TAG`:

```bash
$COMPOSE exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > nolvi-db.dump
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

For a source install, use `-f docker-compose.yml` in both commands. Then remove the installation directory and, if you want, the images (`docker image ls | grep nolvi`).

## Installing without Docker: release artefacts

Every release also carries prebuilt files for a native install, for example a YunoHost package, so that nothing is compiled on the server (a source build needs about 3 GB of RAM). The API, dashboard and portal files come from the same images the release smoke tested; the Factur-X files are the service source of the release commit. Docker is not needed to run them, but you still provide PostgreSQL and a reverse proxy yourself.

The file names use `X.Y.Z` while the download path uses the exact tag name: tag `v1.4` gives version `1.4.0`, so set `NOLVI_TAG=v1.4` and `NOLVI_VERSION=1.4.0`. Download and verify them:

```bash
NOLVI_TAG=v1.4.0
NOLVI_VERSION=1.4.0
curl -fLO "https://github.com/nolvihq/nolvi/releases/download/${NOLVI_TAG}/nolvi-api-${NOLVI_VERSION}-linux-x64.tar.gz"
curl -fLO "https://github.com/nolvihq/nolvi/releases/download/${NOLVI_TAG}/nolvi-web-${NOLVI_VERSION}.tar.gz"
curl -fLO "https://github.com/nolvihq/nolvi/releases/download/${NOLVI_TAG}/nolvi-portal-${NOLVI_VERSION}.tar.gz"
curl -fLO "https://github.com/nolvihq/nolvi/releases/download/${NOLVI_TAG}/nolvi-facturx-${NOLVI_VERSION}.tar.gz"
curl -fLO "https://github.com/nolvihq/nolvi/releases/download/${NOLVI_TAG}/SHA256SUMS"
sha256sum -c --ignore-missing SHA256SUMS
```

`SHA256SUMS` is published next to the files and shares their trust: it detects a damaged download, it is not a signature. From the release after 1.4.0, each tarball and each image also carries a build provenance attestation signed during the release workflow. `gh attestation verify nolvi-api-${NOLVI_VERSION}-linux-x64.tar.gz --repo nolvihq/nolvi` checks that the file was built by that workflow from this repository, and `gh attestation verify oci://ghcr.io/nolvihq/nolvi-api:${NOLVI_VERSION} --repo nolvihq/nolvi` does the same for an image. Each tarball holds a single directory named like the file without its extension. No secret ships in any of them.

Extract as root with `tar -xzf <file> --no-same-owner` into a directory such as `/opt/nolvi`, keep the files owned by root, and run each service as a dedicated unprivileged user (for example a systemd unit with `User=nolvi`) that cannot write to it. That user still needs a writable home directory: Chromium writes its profile and crash database there, and without one the API stops at boot with `chrome_crashpad_handler: --database is required`. A system user created with `--home-dir /nonexistent` has none, so give the API unit one, for example `Environment=HOME=/var/lib/nolvi` (a directory owned by that user, outside the install tree). For Factur-X, the Python that uv installs must be readable by that user: run `uv sync` with `UV_PYTHON_INSTALL_DIR` set to a directory outside root's home (for example `/opt/nolvi/python`). This layout was checked by hand on Debian 12 (files owned by root, both services run by a dedicated user through systemd). The release workflow checks it for the API: it extracts the tarball as root and starts it as an unprivileged user that cannot write to the files.

**API.** Debian 12 on `amd64` and Node.js 24 (the major of the image). Install `chromium`, `fonts-liberation` and `ca-certificates` with apt: the API starts Chromium at boot to render PDFs. You also need PostgreSQL 16. For files, the simplest choice without MinIO is the disk driver: set `STORAGE_DRIVER=local` and `STORAGE_LOCAL_DIR` (see [File storage](#file-storage)); S3-compatible storage with the `MINIO_*` variables also works. The environment is the `api` block of `docker-compose.release.yml` (see [Required variables](#required-variables)) with host values instead of the compose service names: the host in `DATABASE_URL`, `FACTURX_URL` (for example `http://127.0.0.1:8000`) and, in `s3` mode, `MINIO_ENDPOINT`, `MINIO_PORT` and `MINIO_USE_SSL`. Add `PORT=3000` and `PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium`; `NODE_ENV` defaults to `production`. Export the variables (or let systemd do it), extract the tarball and run `./start.sh` from its directory. It applies the migrations, retried up to 8 passes, then starts the API. Exit code 2 means a divergent schema and exit code 3 an invalid configuration: neither is retried (see [UPGRADE.md](../UPGRADE.md)). The code for the first account is printed on a line containing `Code d'installation`. The operator command to reset a password is `node dist/cli.js reset-password <email>`.

**Dashboard and portal.** Static files, with no runtime configuration file: the apps call same-origin paths, so nothing is rebuilt per domain. Serve each at the root of its origin (the Vite base is `/`; a sub-path needs a rebuild). The reverse proxy rules are those of the `Caddyfile`:

- Dashboard origin: `/api/health` goes to the API as `/health`; `/api/*`, `/mcp*` and `/.well-known/oauth-*` go to the API (port 3000); everything else is the static files, with a fallback to `index.html`.
- Portal origin (`PORTAL_APP_URL`): `/portal/*` goes to the API; everything else is the portal files, with the same fallback.
- Cache: `index.html` is never cached without revalidation and `/assets/` is cached for one year (`immutable`), as in `apps/web/nginx.conf` and `apps/portal/nginx.conf`.
- Add the three security headers of the `Caddyfile` to both origins.

Card payment in the dashboard needs a web build made with `VITE_STRIPE_PUBLISHABLE_KEY`, as with the published image (see [Known limitations](#known-limitations)).

**Factur-X.** The service needs Python 3.13, and Debian 12 ships 3.11. Install [uv](https://docs.astral.sh/uv/) 0.13.10, the version pinned by `services/facturx/Dockerfile`: it downloads a managed CPython 3.13 from `.python-version` while running `uv sync --frozen --no-dev` in the extracted directory. Then run `.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000`. Install `libpango-1.0-0`, `libpangocairo-1.0-0`, `libcairo2`, `libgdk-pixbuf-2.0-0`, `libffi-dev` and `fonts-dejavu` with apt, plus `ghostscript` only if you set `FACTURX_BASE_ENGINE=ghostscript`. The Schematron and XSD files come with the `factur-x` package. Java and veraPDF are not needed at runtime (they only serve the conformance gate of the continuous integration).

**Update.** Back up the database first (`pg_dump`, see [UPGRADE.md](../UPGRADE.md)), replace the directories with those of the new version, then restart `start.sh`: the migrations run first.

**What is tested.** The release workflow boots the API tarball on Debian 12 with Node.js 24 against PostgreSQL 16, as an unprivileged user with the files owned by root (migrations, install code, `/health`). The dashboard, portal and Factur-X tarballs are checked for their content only.

## Known limitations

- **Stripe card payment in the dashboard.** The prebuilt dashboard image is built without a Stripe publishable key. To accept cards in the dashboard, install from source and build the dashboard image with your key: `docker compose -f docker-compose.yml --env-file .env build --build-arg VITE_STRIPE_PUBLISHABLE_KEY=pk_live_... web`, then start the stack without `--build`. The compose file passes no build argument to `web`, so every later `up -d --build` rebuilds the dashboard without the key: run the build command again after each one.
- **Proposal signature certificate.** Neither compose file mounts a signing certificate at `SIGNING_P12_PATH`. Until one is mounted, signing a proposal on its public page answers 503 and the rest of the application works. Create the `.p12` with the `openssl` commands of `.env.example` (with `SIGNING_P12_PASSPHRASE` as its passphrase) and mount it read-only in the `api` service, for example with the volume line `./nolvi-signing.p12:/run/secrets/nolvi-signing.p12:ro`. This mount is not covered by the release smoke.
- **Architecture.** Images exist for `linux/amd64` only.
- **Image size.** The API image is about 2.75 GB (Chromium is included to render PDFs), the Factur-X image about 1.32 GB.
- **One API instance per customer.** Scheduled tasks and the signup rate limit assume a single API container. Do not scale the `api` service.

## Troubleshooting

**The API stops at startup with exit code 3 and names example secrets.** The log line starts with `Secrets d'exemple refusés en production :` followed by the names of the variables (never their values). These values are public. Generate new ones with the `openssl` commands of [Configure](#configure), or run `node scripts/init-env.mjs --out <file>` and copy the new values. On an instance that already holds data, read the rotation notes of [UPGRADE.md](../UPGRADE.md#example-secrets-refused-in-production) first: some secrets protect stored data.

**The API names a missing or invalid variable.** Check the variable in `.env` against [Required variables](#required-variables), then start the stack again.

**The database refuses the password.** PostgreSQL reads `POSTGRES_PASSWORD` only when its volume is created. Changing it in `.env` afterwards does not change the role: follow the database password rotation of [UPGRADE.md](../UPGRADE.md#example-secrets-refused-in-production).

**The installation code is refused.** After 20 wrong entries, a new code is drawn. Read the last `Code d'installation` line of the API logs.

**Port 80, 443 or 5174 is already taken.** Set `CADDY_HTTP_PORT`, `CADDY_HTTPS_PORT` or `CADDY_PORTAL_PORT` in `.env`, and update `BETTER_AUTH_URL`, `APP_ORIGIN` and `PORTAL_APP_URL` to the new ports.
