<!-- SPDX-License-Identifier: LicenseRef-Nolvi-EE -->

# Nolvi enterprise edition (`ee/`)

## What lives here

Source-available code under the Nolvi Enterprise License (`ee/LICENSE`). Everything outside this directory is under the
AGPL-3.0. No paid feature exists yet, and Nolvi works without this directory.

## How it is loaded

The build produces `dist/ee.js` only when this directory exists. The API loads that file at run time, after
`@nolvi/edition` has validated `NOLVI_LICENSE_KEY` offline. The public images do not contain it.

## Rules

- Each file starts with the SPDX header.
- Imports from the free edition are type-only, except `@nolvi/shared`.
- Nothing outside `ee/` imports from `ee/` (`tests/ee-boundary.spec.ts`).
- External pull requests do not touch `ee/` without prior agreement.

## Process boundary

The API process loads `dist/ee.js`, so everything that process loads shares its address space with `ee/` code. Copyleft
components that run elsewhere stay elsewhere.

| Component | License | Where it runs | Link with ee code |
|-----------|---------|---------------|-------------------|
| npm dependencies of the API | checked one by one | API process | Same process. Each package stays a separate file and is never inlined into `ee.js`. `node scripts/licenses-audit.mjs check-npm` blocks any package without a branch outside GPL and AGPL, and `check-ee-process` reports the weak copyleft packages and OR choices loaded by this process |
| lightningcss | MPL-2.0 | API process | Same process, separate unmodified file |
| node-forge | BSD-3-Clause OR GPL-2.0 | API process | Same process, used under BSD-3-Clause |
| Chromium | BSD-3-Clause, plus third-party parts under their own licenses | Child process of the API, started by Puppeteer | None: the API talks to it over the DevTools protocol |
| Ghostscript | AGPL-3.0-or-later | `facturx` container | None: separate container, called over HTTP |
| Eclipse Temurin JRE | GPL-2.0-only with the Classpath Exception | `facturx` container | None: separate container |
| veraPDF | GPL-3.0-or-later OR MPL-2.0 | `facturx` container | None: separate container |
| pango, cairo, gdk-pixbuf | LGPL-2.0-or-later, LGPL-2.1-or-later, and LGPL-2.1 OR MPL-1.1 for cairo | `facturx` container | None: separate container |
| MinIO | AGPL-3.0 | Its own container | None: S3 API over HTTP |

The rule: a GPL or AGPL component never enters the API process. If one has to, move it to a separate service or replace
it. Never rely on an exception.

Update this table with each new service. `THIRD_PARTY_NOTICES` lists the same components with their sources.
