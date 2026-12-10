import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// Garde du câblage CI de la phase 1 v1.4 (D-09, D-18, OSS-06, OSS-07) : jobs secret-scan et licenses sans secret,
// gardes de la phase listées par nom dans l'étape « Module contract », actions épinglées par SHA.
// Lecture de fichiers seulement : aucune base, aucun réseau, aucun Docker.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

type Step = { name?: string; uses?: string; run?: string; if?: string; with?: Record<string, unknown> };
type Job = { name?: string; "runs-on"?: string; permissions?: unknown; steps: Step[] };
type Workflow = { on: Record<string, unknown>; permissions?: Record<string, string>; jobs: Record<string, Job> };

const CI_FILE = ".github/workflows/ci.yml";
const ciText = read(CI_FILE);
const ci = parse(ciText) as Workflow;

// Specs racine que la CI lance par nom (elle ne lance pas tout le projet root) : celles d'avant la phase, en tête.
const EXISTING_CONTRACT_SPECS = [
  "tests/module-contract.spec.ts",
  "tests/agent-ready.spec.ts",
  "tests/api-bundle-externals.spec.ts",
  "tests/api-dependency-pins.spec.ts",
  "tests/dev-migrate-tsx.spec.ts",
  "tests/no-library-self-run.spec.ts",
];

// Gardes créées par la phase 1 v1.4 (plans 01-01 à 01-12) et gardes existantes qu'elle modifie.
// Une nouvelle garde racine de la phase s'ajoute ici et dans ci.yml.
const PHASE_SPECS = [
  "tests/release-workflow.spec.ts",
  "tests/init-env.spec.ts",
  "tests/repo-hygiene.spec.ts",
  "tests/licenses.spec.ts",
  "tests/oss-community.spec.ts",
  "tests/cla-workflow.spec.ts",
  "tests/portal-image.spec.ts",
  "tests/dev-setup.spec.ts",
  "tests/public-docs.spec.ts",
  "tests/readme-releasing.spec.ts",
  "tests/ci-wiring.spec.ts",
  "tests/docs-links.spec.ts",
  "tests/i18n-docs.spec.ts",
  "tests/phase1-ops-guards.spec.ts",
  "tests/nolvi-version.spec.ts",
  "tests/release-artefacts.spec.ts",
  // phase 02.3 (ee)
  "tests/ee-load.spec.ts",
  "tests/ee-build.spec.ts",
  "tests/ee-boundary.spec.ts",
];

// Gardes racine d'avant la phase qui n'étaient pas lancées par la CI (parité et clés de traduction, français en dur,
// tirets longs, correspondance des erreurs Factur-X) : elles passaient en local mais rien ne les rendait bloquantes.
const PRE_EXISTING_ROOT_GUARDS = [
  "tests/i18n-parity.spec.ts",
  "tests/i18n-keys.spec.ts",
  "tests/i18n-hardcoded-french.spec.ts",
  "tests/visible-text-dashes.spec.ts",
  "tests/facturx-error-map.spec.ts",
];

const GITLEAKS_VERSION = "8.30.1";
const GITLEAKS_SHA256 = "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb";
// Même commande que la preuve locale de RELEASING.md (item 17).
const GITLEAKS_SCAN = 'gitleaks git --log-opts="--all" --redact --no-banner --config .gitleaks.toml .';

function job(id: string): Job {
  const found = ci.jobs[id];
  expect(found, `job ${id} absent de ${CI_FILE}`).toBeDefined();
  return found;
}

const runs = (j: Job): string => j.steps.map((step) => step.run ?? "").join("\n");

// Lignes de configuration d'un job, hors commentaires (ils citent ce qu'ils interdisent).
function jobLines(id: string): string[] {
  const start = ciText.search(new RegExp(`^  ${id}:\\s*$`, "m"));
  expect(start, `job ${id} absent de ${CI_FILE}`).toBeGreaterThanOrEqual(0);
  const rest = ciText.slice(start + 1);
  const next = rest.search(/^ {2}[\w-]+:\s*$/m);
  return (next < 0 ? rest : rest.slice(0, next)).split("\n").filter((line) => !line.trim().startsWith("#"));
}

function contractSpecs(): string[] {
  const step = job("api-tests").steps.find((s) => s.name === "Module contract");
  expect(step, "étape Module contract absente de api-tests").toBeDefined();
  return (step?.run ?? "").split(/\s+/).filter((token) => token.startsWith("tests/"));
}

describe("ci.yml : jobs existants inchangés", () => {
  it("garde les déclencheurs push sur main et pull_request, et la permission contents: read", () => {
    expect(ci.on.push).toEqual({ branches: ["main"] });
    expect(Object.keys(ci.on)).toContain("pull_request");
    expect(ci.permissions).toEqual({ contents: "read" });
  });

  it("garde les jobs requis et le job UAT, avec un nom égal à leur identifiant", () => {
    for (const id of ["facturx-conformance", "api-tests", "e2e-uat"]) expect(job(id).name).toBe(id);
  });
});

describe("ci.yml : jobs secret-scan et licenses (D-09, D-18)", () => {
  it("porte exactement les noms que RELEASING.md rend obligatoires", () => {
    expect(job("secret-scan").name).toBe("secret-scan");
    expect(job("licenses").name).toBe("licenses");
    const releasing = read("RELEASING.md");
    expect(releasing).toContain("contexts[]=secret-scan");
    expect(releasing).toContain("contexts[]=licenses");
  });

  it.each(["secret-scan", "licenses", "free-edition"])("%s n'utilise aucun secret, ne peut pas être masqué et ne demande aucun droit", (id) => {
    const lines = jobLines(id).join("\n");
    expect(lines).not.toMatch(/secrets\./);
    expect(lines).not.toMatch(/continue-on-error/);
    expect(lines).not.toMatch(/\|\|\s*true/);
    expect(job(id).permissions).toBeUndefined();
  });

  it("secret-scan lit tout l'historique, vérifie le binaire gitleaks par empreinte et lance le même scan que RELEASING.md", () => {
    const scan = job("secret-scan");
    const checkout = scan.steps.find((step) => (step.uses ?? "").startsWith("actions/checkout@"));
    expect(checkout?.with).toMatchObject({ "fetch-depth": 0, "persist-credentials": false });
    const commands = runs(scan);
    expect(commands).toContain(
      `https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz`,
    );
    expect(commands).toContain(GITLEAKS_SHA256);
    expect(commands).toMatch(/sha256sum -c/);
    // La vérification précède l'extraction.
    expect(commands.indexOf("sha256sum -c")).toBeLessThan(commands.indexOf("tar "));
    expect(commands).toContain(GITLEAKS_SCAN);
    expect(read("RELEASING.md")).toContain(GITLEAKS_SCAN);
    expect(commands).toContain("bash scripts/check-private-history.sh");
    expect(scan.steps.some((step) => (step.uses ?? "").includes("gitleaks-action"))).toBe(false);
  });

  it("licenses installe le lockfile figé puis audite les licences npm", () => {
    const commands = runs(job("licenses"));
    expect(commands).toContain("pnpm install --frozen-lockfile");
    expect(commands).toContain("node scripts/licenses-audit.mjs check-npm");
    expect(commands.indexOf("pnpm install")).toBeLessThan(commands.indexOf("check-npm"));
  });

  it("licenses audite aussi les licences du processus qui charge ee (check-ee-process, EE-05), après l'installation", () => {
    const commands = runs(job("licenses"));
    expect(commands).toContain("node scripts/licenses-audit.mjs check-ee-process");
    expect(commands.indexOf("pnpm install")).toBeLessThan(commands.indexOf("check-ee-process"));
    const step = job("licenses").steps.find((s) => (s.run ?? "").includes("check-ee-process"));
    expect(step?.if).toBeUndefined();
  });

  it("facturx-conformance audite les licences Python de l'image qu'il vient de construire", () => {
    const facturx = job("facturx-conformance");
    const step = facturx.steps.find((s) => (s.run ?? "").includes("check-python"));
    expect(step, "étape check-python absente de facturx-conformance").toBeDefined();
    expect(step?.if).toBe("${{ !cancelled() }}");
    expect(step?.run).toContain("nolvi-facturx:ci");
    expect(step?.run).toContain("scripts/python-licenses.py");
    expect(step?.run).toContain("node scripts/licenses-audit.mjs check-python");
    expect(jobLines("facturx-conformance").join("\n")).not.toMatch(/\|\|\s*true/);
  });
});

// #89 : sans ce job, une erreur de lint arrivait sur main sans que rien ne la voie (portal:lint, décembre 2026).
describe("ci.yml : job lint (#89)", () => {
  it("lance le lint Nx de tous les projets, sans secret, sans droit et sans échappatoire", () => {
    expect(job("lint").name).toBe("lint");
    expect(runs(job("lint"))).toContain("pnpm exec nx run-many -t lint");
    const lines = jobLines("lint").join("\n");
    expect(lines).not.toMatch(/secrets\./);
    expect(lines).not.toMatch(/continue-on-error/);
    expect(lines).not.toMatch(/\|\|\s*true/);
    expect(job("lint").permissions).toBeUndefined();
  });
});

describe("ci.yml : gardes de la phase listées par nom (D-18)", () => {
  it("garde les specs déjà listées, en tête et dans le même ordre", () => {
    expect(contractSpecs().slice(0, EXISTING_CONTRACT_SPECS.length)).toEqual(EXISTING_CONTRACT_SPECS);
  });

  it.each(PHASE_SPECS)("%s existe et figure dans l'étape Module contract", (spec) => {
    expect(existsSync(resolve(ROOT, spec)), `${spec} introuvable`).toBe(true);
    expect(contractSpecs()).toContain(spec);
  });

  it.each(PRE_EXISTING_ROOT_GUARDS)("la garde racine %s existe et est lancée par la CI", (spec) => {
    expect(existsSync(resolve(ROOT, spec)), `${spec} introuvable`).toBe(true);
    expect(contractSpecs()).toContain(spec);
  });

  it("ne liste que des fichiers qui existent, chacun une seule fois", () => {
    const specs = contractSpecs();
    expect(new Set(specs).size).toBe(specs.length);
    for (const spec of specs) expect(existsSync(resolve(ROOT, spec)), spec).toBe(true);
  });
});

describe("ci.yml : paquet edition et types d'ee/api dans api-tests (D4, D6)", () => {
  it("l'étape Edition package suit le bundle de production et précède Module contract", () => {
    const names = job("api-tests").steps.map((step) => step.name);
    const edition = names.indexOf("Edition package (license key, ee contract)");
    expect(edition, "étape Edition package absente de api-tests").toBeGreaterThanOrEqual(0);
    expect(edition).toBeGreaterThan(names.findIndex((name) => (name ?? "").startsWith("API production bundle")));
    expect(edition).toBeLessThan(names.indexOf("Module contract"));
    const step = job("api-tests").steps[edition];
    expect(step.if).toBe("${{ !cancelled() }}");
    expect(step.run).toContain("pnpm exec vitest run --root packages/edition");
    expect(step.run).toContain("pnpm exec tsc -p ee/api/tsconfig.json --noEmit");
  });
});

// Les six erreurs de type que l'API porte déjà, une par motif (fichier, code, message) : le job free-edition en attend
// exactement une occurrence de chacune et échoue sur tout le reste. Même texte que le tableau KNOWN_PATTERNS de ci.yml.
const KNOWN_TYPE_ERRORS = [
  "^apps/api/src/config/env-example-boot\\.spec\\.ts\\([0-9]+,[0-9]+\\): error TS2339: Property 'SMTP_HOST' does not exist on type '",
  "^apps/api/src/config/env-example-boot\\.spec\\.ts\\([0-9]+,[0-9]+\\): error TS2339: Property 'MAIL_FROM' does not exist on type '",
  "^apps/api/src/config/env-example-boot\\.spec\\.ts\\([0-9]+,[0-9]+\\): error TS2339: Property 'PAYMENT_LINK_SECRET' does not exist on type '",
  "^apps/api/src/contacts/contacts\\.controller\\.ts\\([0-9]+,[0-9]+\\): error TS2694: Namespace 'global\\.Express' has no exported member 'Multer'\\.",
  "^apps/api/src/contacts/portal-files\\.controller\\.ts\\([0-9]+,[0-9]+\\): error TS2694: Namespace 'global\\.Express' has no exported member 'Multer'\\.",
  "^apps/api/src/contacts/portal-files\\.controller\\.ts\\([0-9]+,[0-9]+\\): error TS2322: Type '\\{ id: [^;]*; contactId: string; filename: any; objectKey: string; contentType: any; sizeBytes: any; \\}' is not assignable to type 'Exact<\\(Without<PortalFileCreateInput, PortalFileUncheckedCreateInput>",
];

// Les six lignes que tsc affiche aujourd'hui sur apps/api (sans les lignes de détail, qui ne contiennent pas « error TS »).
const KNOWN_TSC_LINES = [
  "apps/api/src/config/env-example-boot.spec.ts(34,18): error TS2339: Property 'SMTP_HOST' does not exist on type '{ BETTER_AUTH_SECRET: string; PORTAL_JWT_SECRET: string; WEBHOOK_ENCRYPTION_KEY: string; }'.",
  "apps/api/src/config/env-example-boot.spec.ts(35,18): error TS2339: Property 'MAIL_FROM' does not exist on type '{ BETTER_AUTH_SECRET: string; PORTAL_JWT_SECRET: string; WEBHOOK_ENCRYPTION_KEY: string; }'.",
  "apps/api/src/config/env-example-boot.spec.ts(36,18): error TS2339: Property 'PAYMENT_LINK_SECRET' does not exist on type '{ BETTER_AUTH_SECRET: string; PORTAL_JWT_SECRET: string; WEBHOOK_ENCRYPTION_KEY: string; }'.",
  "apps/api/src/contacts/contacts.controller.ts(86,35): error TS2694: Namespace 'global.Express' has no exported member 'Multer'.",
  "apps/api/src/contacts/portal-files.controller.ts(54,35): error TS2694: Namespace 'global.Express' has no exported member 'Multer'.",
  "apps/api/src/contacts/portal-files.controller.ts(109,7): error TS2322: Type '{ id: `${string}-${string}-${string}-${string}-${string}`; contactId: string; filename: any; objectKey: string; contentType: any; sizeBytes: any; }' is not assignable to type 'Exact<(Without<PortalFileCreateInput, PortalFileUncheckedCreateInput> & PortalFileUncheckedCreateInput) | (Without<...> & PortalFileCreateInput), (Without<...> & PortalFileUncheckedCreateInput) | (Without<...> & PortalFileCreateInput)>'.",
];

// Motifs du tableau KNOWN_PATTERNS=( ... ) de l'étape, un par ligne entre guillemets doubles.
function knownPatternsOf(run: string): string[] {
  const block = /KNOWN_PATTERNS=\(\n([\s\S]*?)\n\s*\)/.exec(run)?.[1] ?? "";
  return block
    .split("\n")
    .map((line) => /^\s*"(.*)"\s*$/.exec(line)?.[1])
    .filter((pattern): pattern is string => pattern !== undefined);
}

describe("ci.yml : job free-edition (D10, EE-04)", () => {
  const free = (): Job => job("free-edition");
  const index = (needle: string): number => free().steps.findIndex((step) => (step.run ?? "").includes(needle));

  it("porte le nom free-edition, tourne sur ubuntu-latest avec NOLVI_FREE_EDITION=1 et un délai borné", () => {
    expect(free().name).toBe("free-edition");
    expect(free()["runs-on"]).toBe("ubuntu-latest");
    expect((free() as Job & { env?: Record<string, string> }).env?.NOLVI_FREE_EDITION).toBe("1");
    expect((free() as Job & { "timeout-minutes"?: number })["timeout-minutes"]).toBeGreaterThan(0);
  });

  it("commence par le checkout épinglé, puis supprime ee/ du disque (rm -rf, jamais git rm) avant l'installation", () => {
    const [first] = free().steps;
    expect(first.uses ?? "").toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(first.with).toMatchObject({ "persist-credentials": false });
    const remove = index("rm -rf ee");
    expect(remove, "étape rm -rf ee absente").toBeGreaterThan(0);
    expect(free().steps[remove].run).toContain("test ! -e ee");
    expect(remove).toBeLessThan(index("pnpm install --frozen-lockfile"));
    expect(jobLines("free-edition").join("\n")).not.toMatch(/git rm/);
  });

  it("construit le bundle API puis prouve qu'aucun ee.js n'a été produit", () => {
    const commands = runs(free());
    expect(commands).toContain("node apps/api/esbuild.mjs");
    expect(commands.indexOf("node apps/api/esbuild.mjs")).toBeLessThan(commands.indexOf("test ! -e apps/api/dist/ee.js"));
    expect(commands).toContain("test ! -e apps/api/dist/ee.js");
  });

  it("vérifie les types de edition et de l'API, lint apps et packages, lance edition et la suite API complète", () => {
    const commands = runs(free());
    for (const command of [
      "pnpm exec tsc -p packages/edition/tsconfig.json --noEmit",
      "tsc -p apps/api/tsconfig.json --noEmit",
      "pnpm exec eslint apps packages",
      "pnpm exec vitest run --root packages/edition",
      "pnpm exec vitest run --root apps/api",
    ]) {
      expect(commands, command).toContain(command);
    }
  });

  it("filtre exactement les six erreurs de type connues (fichier, code, message) et échoue si tsc plante sans erreur de type", () => {
    const step = free().steps.find((s) => (s.run ?? "").includes("tsc -p apps/api/tsconfig.json"));
    const run = step?.run ?? "";
    // Chaque motif du filtre figure tel quel dans l'étape, dans le tableau KNOWN_PATTERNS (fichier, code et message).
    expect(knownPatternsOf(run)).toEqual(KNOWN_TYPE_ERRORS);
    expect(run).toContain("error TS");
    expect(run).toContain("set +e");
    expect(run).not.toMatch(/\|\|\s*true/);
  });

  it("chaque erreur connue n'est reconnue que par son motif, et une erreur voisine (autre message, autre fichier) ne l'est pas (WR-03)", () => {
    const patterns = KNOWN_TYPE_ERRORS.map((pattern) => new RegExp(pattern));
    const matching = (line: string): number => patterns.filter((pattern) => pattern.test(line)).length;
    for (const line of KNOWN_TSC_LINES) expect(matching(line), line).toBe(1);
    // Une nouvelle erreur TS2322 dans le même fichier, avec un autre message : refusée.
    expect(matching("apps/api/src/contacts/portal-files.controller.ts(120,5): error TS2322: Type 'string' is not assignable to type 'number'.")).toBe(0);
    // Une autre propriété d'env, la même erreur ailleurs, ou le même code dans un autre contrôleur : refusés.
    expect(matching("apps/api/src/config/env-example-boot.spec.ts(40,18): error TS2339: Property 'SMTP_PORT' does not exist on type '{}'.")).toBe(0);
    expect(matching("apps/api/src/config/env.spec.ts(34,18): error TS2339: Property 'SMTP_HOST' does not exist on type '{}'.")).toBe(0);
    expect(matching("apps/api/src/invoices/invoices.controller.ts(9,3): error TS2694: Namespace 'global.Express' has no exported member 'Multer'.")).toBe(0);
  });

  it("attend exactement une occurrence de chaque erreur connue : une répétition fait échouer l'étape (WR-03)", () => {
    const step = free().steps.find((s) => (s.run ?? "").includes("tsc -p apps/api/tsconfig.json"));
    const run = step?.run ?? "";
    expect(knownPatternsOf(run)).toHaveLength(6);
    expect(run).toContain('grep -c -E "$pattern" "$LOG"');
    expect(run).toMatch(/\[ "\$count" -gt 1 \]/);
  });

  it("lance comme gardes racine exactement les specs de Module contract, en NOLVI_FREE_EDITION=1", () => {
    const guard = free().steps.find((s) => s.name === "Root guards (free edition)");
    expect(guard, "étape Root guards (free edition) absente").toBeDefined();
    const run = guard?.run ?? "";
    expect(run).toContain("pnpm exec vitest run --project root");
    const specs = run.split(/\s+/).filter((token) => token.startsWith("tests/"));
    expect(specs).toEqual(contractSpecs());
  });

  it("les étapes de contrôle après l'installation continuent même si l'une échoue", () => {
    const steps = free().steps;
    for (const name of ["Lint", "Root guards (free edition)", "Edition package", "API full suite (free edition)"]) {
      const step = steps.find((s) => s.name === name);
      expect(step, `étape ${name} absente`).toBeDefined();
      expect(step?.if).toBe("${{ !cancelled() }}");
    }
  });
});

describe("workflows : actions épinglées par SHA (T-01-35)", () => {
  const files = readdirSync(resolve(ROOT, ".github/workflows")).filter((file) => /\.ya?ml$/.test(file));

  it("lit au moins les trois workflows du dépôt", () => {
    expect(files).toEqual(expect.arrayContaining(["ci.yml", "cla.yml", "release.yml"]));
  });

  it.each(files)("%s épingle chaque action sur un SHA de 40 caractères avec la version en commentaire", (file) => {
    const usesLines = read(`.github/workflows/${file}`)
      .split("\n")
      .filter((line) => /^\s*-?\s*uses:/.test(line));
    expect(usesLines.length).toBeGreaterThan(0);
    for (const line of usesLines) expect(line).toMatch(/@[0-9a-f]{40} # v\d/);
  });
});
