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

  it.each(["secret-scan", "licenses"])("%s n'utilise aucun secret, ne peut pas être masqué et ne demande aucun droit", (id) => {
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
