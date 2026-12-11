# Security Policy

Nolvi handles authentication, multi-tenant data isolation, payments, and personal
data (GDPR scope). We take security reports seriously.

## Reporting a Vulnerability

**Please do not open public issues for security vulnerabilities.**

Report privately through GitHub's [private vulnerability reporting](https://github.com/nolvihq/nolvi/security/advisories/new)
(Security tab, "Report a vulnerability"). If that is unavailable, email
[contact@solidscale.tech](mailto:contact@solidscale.tech) with "Nolvi security" in the
subject, or contact the maintainer [@assinscreedFC](https://github.com/assinscreedFC).

Please include:

- A description of the vulnerability and its impact.
- Steps to reproduce (proof of concept if possible).
- Affected version / commit and component (e.g. `apps/api`, auth, payments).

We aim to acknowledge reports within 5 business days and to provide a remediation
timeline after triage. Coordinated disclosure is appreciated: please give us a
reasonable window to ship a fix before public disclosure.

## Supported Versions

Nolvi is in active development. Security fixes target the latest release line (`1.4.x`)
and `main`. Tagged releases are snapshots; fixes are not backported to older lines unless
stated otherwise.

| Version | Supported |
|---------|-----------|
| `main` | Yes |
| `1.4.x` (latest release line) | Yes |
| `1.3.x` and older | No, upgrade to the latest release |

## Scope

In scope: the Nolvi core (this repository): API, web dashboard, client portal,
domain packages, the Factur-X service (`services/facturx`), multi-tenant isolation,
auth, and payment and invoicing flows.

Out of scope: third-party services (Stripe, Anthropic, MinIO), your own deployment
configuration, and the contents of `.env` files (operator responsibility).

## Hardening Notes for Self-Hosters

- Generate every secret of `.env` with `node scripts/init-env.mjs` or the `openssl` commands of
  `.env.example`. In production the API refuses to start with an example value (see
  [docs/self-hosting.md](docs/self-hosting.md)).
- Never commit `.env`; keep PKCS#12 signing material out of version control.
- Terminate TLS at the reverse proxy (Caddy) and restrict database/MinIO to
  the internal Docker network.
- Keep the deployment on the latest release of the supported line.
