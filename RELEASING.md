# Releasing Nolvi

This document is the maintainer release process and the owner checklist that turns the prepared repository
into a public one. Nothing has been published: the repository is private, no release image has been pushed to
GHCR, no GitHub release exists and the release images exist only on the machine that built them. Every command
below is run by the owner, in the order given. No automation runs them, and no contributor or coding agent may
run them on the owner's behalf.

## What is automated and what is not

Automated, and gated:

- `.github/workflows/release.yml` (workflow `Release`) runs on a pushed `v*` tag or on a manual dispatch with the
  inputs `tag` and `publish`. Its `dry-run` job builds the four images (`nolvi-api`, `nolvi-web`,
  `nolvi-portal`, `nolvi-facturx`), starts them cold with `docker-compose.release.yml` and runs the operator
  drill. It never pushes anything. Both jobs then build and check the release artefacts for installs without
  Docker (`scripts/release-artefacts.sh`, `scripts/release-artefacts-smoke.sh`): four tarballs (API, dashboard,
  portal, Factur-X) taken from the tested images and from `HEAD`, a `SHA256SUMS` file, a content check of every
  tarball and a boot of the API tarball on Debian 12 with Node.js 24 against PostgreSQL 16. The dry run job uploads
  nothing.
- Its `publish` job runs only when the repository variable `NOLVI_RELEASE_PUBLISH` is `true` (and, for a manual
  run, when the `publish` input is also true). It rebuilds and smoke-tests its own images, then creates a **draft**
  GitHub release (this verifies the tag before anything is public) with the notes of `CHANGELOG.md` and three
  installation assets: `docker-compose.release.yml`, `nolvi.env.example` (a copy of `.env.example`: GitHub renames
  an asset whose name starts with a dot) and `Caddyfile`. The same single command attaches the four artefact
  tarballs and `SHA256SUMS`, so the draft gets all of them or none. Only then does it push the images with
  `bash scripts/release-push.sh <version> --confirm-push`. The `latest` image tag moves (`--latest`) only when
  `node scripts/release.mjs is-latest <tag>` finds that the version is the highest `vX.Y.Z` tag, so a re-run on an
  older tag never moves `latest` backwards. If the draft step fails (for example a release already exists for the
  tag), nothing was pushed: delete the stale draft and run again.
- Without the variable, the gate is closed: a tag push only runs the dry run.

Only the owner does the rest: legal review, history decision, merges to `main`, repository settings, the tag,
the variable, package visibility, publishing the draft and the visibility switch.

## Local dry run

Run it from the repository root on a clean checkout, before every release:

```bash
bash scripts/release-dry-run.sh --tag v1.3.1
```

It checks out a commit (`HEAD`, or the one given with `--ref`) in a temporary worktree. The tag is only a string:
no git tag is needed, created or moved. It reads the version with `node scripts/release.mjs version`,
renders the notes with `node scripts/release.mjs notes`, builds the four images with
`scripts/release-images.sh`, then runs `scripts/release-smoke.sh`: cold start with random secrets from
`node scripts/init-env.mjs`, health probes of api, portal, web and facturx through Caddy, then the backup,
restore and update drill of `docs/self-hosting.md`. It never pushes, never tags and never logs in to a registry.

It then builds and checks the release artefacts for installs without Docker (see "Installing without Docker:
release artefacts" in `docs/self-hosting.md`) with `scripts/release-artefacts.sh` and
`scripts/release-artefacts-smoke.sh`. This needs the network: pnpm downloads the API runtime packages inside the
`nolvi-api` image. By default the artefacts are removed with the temporary worktree. Pass
`--artefacts-dir <dir>` (a directory outside the repository that does not exist or is empty) to keep them, for
example to test a native install by hand, and `--no-artefacts` to skip them. `--no-smoke` also skips the
Debian 12 boot of the API tarball and keeps only the content check. The names, sizes and the kept path are printed
at the end; no size has been measured yet.

Measured on the build machine for `--tag v1.3` (mostly cached layers): 245 s in total. Image sizes:
`nolvi-api` 2.75 GB, `nolvi-facturx` 1.32 GB, `nolvi-web` 105 MB, `nolvi-portal` 102 MB. A cold build takes
longer; free memory fell from 3.6 GB to 0.5 GB during the api build.

## Owner checklist

The items are in a safe order: decisions that cannot be undone once the repository is public come first, the
first release comes next, and the visibility switch is the very last step. Tick each item only when its check
passes. The repository is `nolvihq/nolvi`.

## Before going public

- [x] **1. CLA text final, legal review still recommended.**
  Why: `.github/CLA.md` grants the maintainer the right to relicense contributions (AGPL-3.0 core and a future
  proprietary `/ee` licence), under French law and French courts.
  Done on 2026-12-01: the owner removed the "Draft pending legal review" notice without a lawyer's review, before
  any signature. A legal review of the governing law, the clause for contributions made on behalf of an entity and
  the relicensing grant is still recommended. If the text changes after a first signature, bump the version: the
  signatures live under `signatures/v1/`, and a `v2` text forces re-signing.
  Mechanism note: `.github/workflows/cla.yml` uses `contributor-assistant/github-action` v2.6.1 pinned by SHA.
  That action is archived and declares `using: node20`. If GitHub no longer runs it (checked in item 8), vendor
  it: copy its `action.yml`, `dist/` and its Apache-2.0 `LICENSE` and `NOTICE` from the pinned SHA into
  `.github/actions/cla/`, set `using: node24` in that `action.yml`, record the source SHA in a comment, and
  replace the `uses:` line with `uses: ./.github/actions/cla`. A hosted alternative is the CLA Assistant service
  (`cla-assistant/cla-assistant`), which keeps signatures outside the repository.

- [ ] **2. Decide what to do with the AI co-author trailers.**
  Why: 30 `Co-Authored-By` trailers naming Claude are reachable from `origin/main` (case-insensitive
  `^co-authored-by:.*claude`). The local-only branch `backup/pre-coauthor-rewrite` holds 146. AGENTS.md forbids
  them in new commits; old commits keep them until the owner decides. The secret scan is clean either way.
  Count them again:

  ```bash
  git fetch origin
  git log origin/main --format=%B | grep -i -c '^co-authored-by:.*claude'
  ```

  - Option A, leave history as is. Nothing to run. The trailers become public with the repository.
  - Option B, rewrite before going public. Consequences: every branch and every tag (`v1.0` to `v1.3`) gets new
    commit IDs and must be force-pushed; `main` is protected, so force pushes must be allowed on it for the
    duration and turned off again; the pull request refs `refs/pull/1` and `refs/pull/2` that GitHub keeps
    still point to the old commits, and any existing clone or fork keeps them too; every collaborator, you
    included, re-clones afterwards.
    Run it after item 4 (the phase branch exists only locally until then, so a rewrite before the merge would
    miss it and the merge would bring the trailers back). Work in a separate bare clone, never in your working
    copy, with `git filter-repo` (installed separately). `git filter-repo` removes the `origin` remote, so add it
    back before pushing, then push each branch and each tag you keep by name:

    ```bash
    git clone --bare https://github.com/nolvihq/nolvi.git nolvi-rewrite.git
    cd nolvi-rewrite.git
    git filter-repo --message-callback 'import re; return re.sub(rb"(?mi)^co-authored-by:.*claude.*\n?", b"", message)'
    git log --all --format=%B | grep -i -c '^co-authored-by:.*claude'
    git remote add origin https://github.com/nolvihq/nolvi.git
    git push --force origin main
    git push --force origin v1.0 v1.1 v1.2 v1.3
    ```

    The count must print `0` before any push. The recipe was rehearsed on a scratch repository (bare clone,
    rewrite, remote added back, push by name), not on this repository.
  - Rules for both options: history is never rewritten without this decision. Never use `git push --mirror` and
    never use `git push --all`: both would publish local-only branches. `backup/pre-coauthor-rewrite` must never
    be pushed; delete it locally once the decision is made:

    ```bash
    git branch -D backup/pre-coauthor-rewrite
    ```

- [ ] **3. Review the remote branches.**
  Why: every remote branch becomes public with the repository. Today the remote has `main` plus three merged or
  old branches: `gsd/phase-03-factures-acompte`, `gsd/phase-04-inscription-onboarding-rgpd` and
  `refactor/branding-shared-source`. Keep the ones you want to publish and delete the others:

  ```bash
  git ls-remote --heads origin
  git push origin --delete gsd/phase-03-factures-acompte
  git push origin --delete gsd/phase-04-inscription-onboarding-rgpd
  git push origin --delete refactor/branding-shared-source
  ```

- [ ] **4. Merge the phase branch into `main` through a pull request.**
  Why: everything under `.github/` (CLA check, issue forms, Dependabot, CODEOWNERS, release workflow) acts only
  from the default branch. Prerequisites: item 2 decided. Pull request #2 (v1.3) is already merged into `main` and the tag `v1.3` is pushed; this phase is
  the next pull request.

  ```bash
  git push -u origin gsd/v1.4-phase-01-open-source
  gh pr create --repo nolvihq/nolvi --base main --head gsd/v1.4-phase-01-open-source \
    --title "Open-source readiness (v1.4 phase 1)" --body "Repository ready for open source. See RELEASING.md."
  gh pr checks gsd/v1.4-phase-01-open-source --repo nolvihq/nolvi --watch
  ```

  Wait for the required checks `facturx-conformance` and `api-tests`, then merge. With option B of item 2, run
  the rewrite now, delete the merged phase branch on the remote, and re-clone before going on.

- [ ] **5. Add the new jobs to the required status checks of `main`.**
  Why: `main` requires only `facturx-conformance` and `api-tests` today. The secret scan and the licence audit
  should block a merge too. Prerequisites: the jobs `secret-scan` and `licenses` have run green on `main` at
  least once (a context that never ran blocks every pull request).

  ```bash
  gh api repos/nolvihq/nolvi/branches/main/protection/required_status_checks/contexts
  gh api -X POST repos/nolvihq/nolvi/branches/main/protection/required_status_checks/contexts \
    -f 'contexts[]=secret-scan' -f 'contexts[]=licenses'
  ```

  The CLA check is added in item 8, after it has passed once.
  Optional: "Require review from Code Owners" (Settings > Branches > rule for `main` > Require a pull request
  before merging > Require review from Code Owners). With a single maintainer this means your own pull requests
  need an approval you cannot give; since admins are not included in the rule today, you would merge them as an
  admin. Turn it on when a second maintainer joins, or accept the bypass.

- [ ] **6. Enable Discussions.**
  Why: the issue chooser, CONTRIBUTING.md and `docs/self-hosting.md` send questions to
  `https://github.com/nolvihq/nolvi/discussions`.

  ```bash
  gh repo edit nolvihq/nolvi --enable-discussions
  ```

  Then, in the web UI (Discussions > the pencil next to Categories), keep or create the categories Q&A, Ideas,
  Show and tell and Announcements. Announcements should be maintainer-only.

- [ ] **7. Labels.**
  Why: `good first issue` and `help wanted` already exist (GitHub defaults); check they are still there. The area
  labels below are optional and help triage:

  ```bash
  gh label list --repo nolvihq/nolvi
  gh label create area:api --repo nolvihq/nolvi --color 1D76DB --description "NestJS API (apps/api)"
  gh label create area:web --repo nolvihq/nolvi --color 5319E7 --description "Dashboard (apps/web)"
  gh label create area:portal --repo nolvihq/nolvi --color 0E8A16 --description "Client portal (apps/portal)"
  gh label create area:facturx --repo nolvihq/nolvi --color FBCA04 --description "Factur-X service (services/facturx)"
  gh label create i18n --repo nolvihq/nolvi --color C5DEF5 --description "French and English catalogues"
  gh label create needs-triage --repo nolvihq/nolvi --color D93F0B --description "Not reviewed by a maintainer yet"
  ```

- [ ] **8. Create the `cla-signatures` branch and prove the CLA check.**
  Why: the CLA workflow stores signatures in `signatures/v1/cla.json` on the unprotected branch `cla-signatures`,
  never on `main`. The branch must exist before the first external pull request. It is created as an orphan
  commit on the empty tree, without switching your working copy:

  ```bash
  sha=$(git commit-tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904 -m "chore(cla): branche des signatures du CLA")
  git push origin "$sha:refs/heads/cla-signatures"
  ```

  Do not add a protection rule to `cla-signatures`. Then, from a second GitHub account: while the repository is
  private, invite that account as a read collaborator first
  (`gh api -X PUT repos/nolvihq/nolvi/collaborators/<second-account> -f permission=pull`) and remove it
  after the test; if it still cannot fork, run this test right after item 17, before announcing the repository.
  Fork the repository, open a small pull request, check that the CLA comment appears, sign by commenting
  `I have read the Nolvi CLA v1 and I hereby sign it.`, and check that the check turns green and that
  `signatures/v1/cla.json` appears on `cla-signatures`. Check that a Dependabot pull request is not blocked (the
  bot is in the allowlist). If the action fails to start, apply the vendored fallback of item 1. Once the check
  has passed once, add it to the required status checks (the context is the job name `cla`, shown as
  `CLA / cla` in the checks list; confirm the exact name in the list first):

  ```bash
  gh api -X POST repos/nolvihq/nolvi/branches/main/protection/required_status_checks/contexts \
    -f 'contexts[]=cla'
  ```

- [ ] **9. Dependabot and security settings.**
  Why: version updates are read from `.github/dependabot.yml` on the default branch once item 4 is merged.
  Alerts and security updates are repository settings:

  ```bash
  gh api -X PUT repos/nolvihq/nolvi/vulnerability-alerts
  gh api -X PUT repos/nolvihq/nolvi/automated-security-fixes
  gh api repos/nolvihq/nolvi/automated-security-fixes
  ```

  Review the first Dependabot pull requests: the configuration uses `versioning-strategy: increase` and
  CONTRIBUTING.md asks for the same specifier between `apps/api` and the packages. If a pull request rewrites
  exact pins into ranges, or `tests/api-dependency-pins.spec.ts` fails on it, switch to Renovate with
  `rangeStrategy: replace`. Private vulnerability reporting, secret scanning and push protection are turned on
  in the last item, right after the switch.

- [ ] **10. Licence decisions on the bundled services.**
  Why: the compose files pull `redis:7`, which resolves to Redis 7.4 (RSALv2 or SSPLv1, not OSI open source).
  Nolvi does not redistribute it and the API reads no `REDIS_URL`. Pick one:
  - pin `redis:7.2` (BSD-3-Clause) in `docker-compose.yml` and `docker-compose.release.yml`;
  - switch to Valkey (BSD-3-Clause), a drop-in image;
  - drop the `redis` service, since no API source reads it.
  Then update `THIRD_PARTY_NOTICES` and the Redis note of `docs/self-hosting.md` (Known limitations).
  Also confirm, in the same licence review: `saxonche` (MPL-2.0, most files marked "incompatible with secondary
  licenses") is an installed dependency of the separate Factur-X service, not combined with AGPL source; MinIO
  (AGPL-3.0) runs as a separate service pulled from its upstream image; Ghostscript (AGPL-3.0-or-later) ships in
  the Factur-X image and runs as a separate process.

- [ ] **11. README captures.**
  Why: the README shows no screenshot yet, only a marked placeholder. `docs/readme-captures.md` lists each
  capture to produce. Produce them in the motion-lab repository through its `routing-motion-lab` skill, check
  each one with `node tools/controle_image.mjs`, look at the image and its 690 px board, and only then commit
  the files under `docs/assets/` and replace the `README-CAPTURES` marker in `README.md`. An image that fails
  the check is not published.

## First public release

The first public tag is `v1.3.1` (product code is that of 1.3.0; `v1.4.0` is the alternative if you prefer to
wait for the v1.4 features). The tag `v1.3` stays untouched: it points to the commit before the packaging
and is never moved or deleted.

- [ ] **12. Prepare the release commit.**
  Prerequisites: items 1 to 11 done, `main` up to date. On a branch from `main`:
  1. Set `NOLVI_VERSION = "1.3.1"` in `packages/shared/src/version.ts`. `tests/nolvi-version.spec.ts` fails
     when a tag is above it, so this change lands before the tag.
     When the minor changes (for example `1.4.x` to `1.5.0`), also update Supported Versions in `SECURITY.md`
     in the same commit: `tests/public-docs.spec.ts` reads the supported line from `NOLVI_VERSION` and fails
     until the table names it.
  2. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [1.3.1] - <date>`, add a new empty `## [Unreleased]`
     above it, and update the links at the bottom:
     `[Unreleased]: https://github.com/nolvihq/nolvi/compare/v1.3.1...HEAD` and
     `[1.3.1]: https://github.com/nolvihq/nolvi/compare/v1.3...v1.3.1`.
  3. Regenerate the notices from the Factur-X image of this commit:

     ```bash
     docker run --rm -i --entrypoint /app/.venv/bin/python ghcr.io/nolvihq/nolvi-facturx:1.3.1 -I - < scripts/python-licenses.py > python-licenses.json
     node scripts/licenses-audit.mjs write --python-json python-licenses.json
     rm python-licenses.json
     ```

     The image comes from the dry run of the next step; run the dry run once, regenerate, then run it again if
     `THIRD_PARTY_NOTICES` changed.
  4. Check the notes and run the dry run:

     ```bash
     node scripts/release.mjs notes v1.3.1
     bash scripts/release-dry-run.sh --tag v1.3.1
     ```

     The dry run builds the current commit; `--tag` only names the version, no git tag is created.
  5. Open the pull request, wait for the required checks, merge.

- [ ] **13. Open the publication gate and push the tag.**

  ```bash
  gh variable set NOLVI_RELEASE_PUBLISH --repo nolvihq/nolvi --body true
  git fetch origin
  git tag -a v1.3.1 origin/main -m "Nolvi 1.3.1"
  git push origin v1.3.1
  gh run watch --repo nolvihq/nolvi
  ```

  Push only this tag by name. The `publish` job builds, smoke-tests and pushes the images, then creates the draft.

- [ ] **14. Close the publication gate.**
  Right after the run, whether it passed or not, remove the variable so the gate is closed again:

  ```bash
  gh variable delete NOLVI_RELEASE_PUBLISH --repo nolvihq/nolvi
  gh variable list --repo nolvihq/nolvi
  ```

- [ ] **15. Review the draft and the packages.**
  Check the draft notes against `CHANGELOG.md` and the assets: the three installation files
  (`docker-compose.release.yml`, `.env.example`, `Caddyfile`), the four artefact tarballs and `SHA256SUMS`:

  ```bash
  gh release view v1.3.1 --repo nolvihq/nolvi
  ```

  GHCR packages are private on first push. For each of `nolvi-api`, `nolvi-web`, `nolvi-portal` and
  `nolvi-facturx`: open the package from your GitHub profile (Packages), Package settings > Change visibility >
  Public, and Connect repository > `nolvihq/nolvi` (the images carry no
  `org.opencontainers.image.source` label yet, so the link is not automatic). Then check an anonymous pull works:

  ```bash
  docker logout ghcr.io
  docker pull ghcr.io/nolvihq/nolvi-api:1.3.1
  ```

- [ ] **16. Publish the release.**

  ```bash
  gh release edit v1.3.1 --repo nolvihq/nolvi --draft=false
  ```

  Then, in a pull request: remove the README sentence that says release images are not published yet (section
  Status) and the "once a release is published" wording of its Quick start.

## Switch the repository to public

This section is last on purpose. Run the scans on a fresh full clone of the remote, so they see exactly what will
become public, including the pull request refs that a plain clone does not fetch.

- [ ] **17. Final scans, then switch the repository to public.**
  Prerequisites: items 1 to 16 done, `gitleaks` 8.30 or later installed.

  ```bash
  git clone https://github.com/nolvihq/nolvi.git nolvi-final-scan
  cd nolvi-final-scan
  git fetch origin '+refs/heads/*:refs/remotes/origin/*' '+refs/pull/*:refs/remotes/pull/*' '+refs/tags/*:refs/tags/*'
  gitleaks git --log-opts="--all" --redact --no-banner --config .gitleaks.toml .
  bash scripts/check-private-history.sh
  git branch -r
  ```

  Both scans must exit 0 (`check-private-history.sh` prints `OK: 17 paths, 0 tracked, 0 commits` and exits 2 on
  a shallow clone). `git branch -r` must list only the branches you decided to publish. Then switch, and turn on
  the settings that exist only for public repositories:

  ```bash
  gh repo edit nolvihq/nolvi --visibility public --accept-visibility-change-consequences
  gh api -X PUT repos/nolvihq/nolvi/private-vulnerability-reporting
  gh api -X PATCH repos/nolvihq/nolvi \
    -f 'security_and_analysis[secret_scanning][status]=enabled' \
    -f 'security_and_analysis[secret_scanning_push_protection][status]=enabled'
  gh api repos/nolvihq/nolvi --jq '{visibility, security_and_analysis}'
  ```

  `SECURITY.md` asks reporters to use private vulnerability reporting, so run the second command right after
  the switch.

## Follow-ups

Not blocking the first public release:

- arm64 images (native arm64 runners or QEMU in the release workflow); images are amd64 only today.
- A slimmer API image (2.75 GB today, mostly Chromium and the full `node_modules`).
- Runtime configuration of the Stripe publishable key in the web image. The prebuilt dashboard image ships
  without it, so card payment in the dashboard needs a source build with
  `--build-arg VITE_STRIPE_PUBLISHABLE_KEY=pk_live_...` (see `docs/self-hosting.md`, Known limitations).
- An `org.opencontainers.image.source` label on the four images, so GHCR links new packages to the repository.
- The vendored CLA action of item 1, if the archived action stops running.
- Renovate with `rangeStrategy: replace`, if Dependabot rewrites exact pins.
