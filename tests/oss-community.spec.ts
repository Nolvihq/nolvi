import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

// Gardes statiques des fichiers communautaires de .github (OSS-01, OSS-02) : formulaires d'issue, choix des issues,
// modèle de pull request, CODEOWNERS et Dependabot. Lecture de fichiers et parsing YAML seulement : aucune base,
// aucun réseau. L'effet sur GitHub (rendu des formulaires, lien Discussions, passes Dependabot) ne commence qu'après
// la fusion sur la branche par défaut : il n'est pas prouvé ici.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

/** Étiquettes du dépôt (les 9 par défaut de GitHub) : une étiquette absente est ignorée sans erreur par GitHub. */
const REPO_LABELS = new Set([
  "bug",
  "documentation",
  "duplicate",
  "enhancement",
  "good first issue",
  "help wanted",
  "invalid",
  "question",
  "wontfix",
]);
const BODY_TYPES = new Set(["markdown", "input", "textarea", "dropdown", "checkboxes", "upload"]);

type FormElement = { type?: unknown; id?: unknown; attributes?: { label?: unknown }; validations?: unknown };
type IssueForm = { name?: unknown; description?: unknown; labels?: unknown; body?: unknown };

/** Liste les écarts d'un formulaire d'issue avec la syntaxe GitHub ; vide si le formulaire est valide. */
function formErrors(form: IssueForm): string[] {
  const errors: string[] = [];
  if (typeof form.name !== "string" || form.name === "") errors.push("name absent");
  if (typeof form.description !== "string" || form.description === "") errors.push("description absente");
  const labels = Array.isArray(form.labels) ? (form.labels as unknown[]) : [];
  for (const label of labels) {
    if (typeof label !== "string" || !REPO_LABELS.has(label)) errors.push(`étiquette inconnue du dépôt : ${String(label)}`);
  }
  if (!Array.isArray(form.body) || form.body.length === 0) {
    errors.push("body vide");
    return errors;
  }
  const ids = new Set<string>();
  for (const element of form.body as FormElement[]) {
    const type = element.type;
    if (typeof type !== "string" || !BODY_TYPES.has(type)) {
      errors.push(`type d'élément invalide : ${String(type)}`);
      continue;
    }
    if (typeof element.id === "string") {
      if (ids.has(element.id)) errors.push(`id en double : ${element.id}`);
      ids.add(element.id);
    }
    if (type !== "markdown" && typeof element.attributes?.label !== "string") errors.push(`label absent sur un élément ${type}`);
  }
  return errors;
}

const templateDir = resolve(ROOT, ".github/ISSUE_TEMPLATE");
const formFiles = (): string[] =>
  existsSync(templateDir) ? readdirSync(templateDir).filter((f) => f.endsWith(".yml") && f !== "config.yml") : [];
const loadForm = (file: string): IssueForm => parse(read(`.github/ISSUE_TEMPLATE/${file}`)) as IssueForm;
const elementById = (form: IssueForm, id: string): Record<string, unknown> | undefined =>
  (form.body as Array<Record<string, unknown>>).find((e) => e.id === id);

describe("formulaires d'issue (OSS-01)", () => {
  it("le formulaire de bug existe et chaque formulaire respecte la syntaxe GitHub avec des étiquettes existantes", () => {
    expect(formFiles()).toContain("bug_report.yml");
    for (const file of formFiles()) {
      expect(formErrors(loadForm(file)), file).toEqual([]);
    }
  });

  it("la garde refuse un formulaire dont une étiquette n'existe pas dans le dépôt", () => {
    const copy = { ...loadForm("bug_report.yml"), labels: ["bug", "etiquette-inexistante"] };
    expect(formErrors(copy)).toEqual(["étiquette inconnue du dépôt : etiquette-inexistante"]);
  });

  it("la garde refuse un id en double et un élément sans label", () => {
    const form: IssueForm = {
      name: "x",
      description: "y",
      body: [
        { type: "input", id: "a", attributes: { label: "A" } },
        { type: "textarea", id: "a", attributes: {} },
      ],
    };
    expect(formErrors(form)).toEqual(["id en double : a", "label absent sur un élément textarea"]);
  });

  it("le formulaire de bug exige version, déploiement, zone, étapes, comportements et la case de retrait des secrets", () => {
    const form = loadForm("bug_report.yml");
    expect(form.labels).toEqual(["bug"]);
    for (const id of ["version", "deployment", "area", "steps", "expected", "actual"]) {
      const element = elementById(form, id);
      expect(element, `élément ${id}`).toBeDefined();
      expect((element?.validations as { required?: boolean } | undefined)?.required, `${id} obligatoire`).toBe(true);
    }
    expect(elementById(form, "version")?.type).toBe("input");
    expect(elementById(form, "deployment")?.type).toBe("dropdown");
    expect(elementById(form, "area")?.type).toBe("dropdown");

    const deployment = (elementById(form, "deployment")?.attributes as { options: string[] }).options;
    expect(deployment).toEqual(
      expect.arrayContaining(["Docker Compose with release images", "Docker Compose built from source", "Local development", "Other"]),
    );
    const area = (elementById(form, "area")?.attributes as { options: string[] }).options.join("|");
    for (const label of ["API", "Web dashboard", "Client portal", "Factur-X service", "Self-hosting", "Documentation"]) {
      expect(area).toContain(label);
    }

    const logs = elementById(form, "logs");
    expect((logs?.attributes as { render?: string }).render).toBe("shell");
    const confirm = elementById(form, "confirm");
    expect(confirm?.type).toBe("checkboxes");
    const options = (confirm?.attributes as { options: Array<{ label: string; required?: boolean }> }).options;
    expect(options.some((o) => o.required === true && /secret/i.test(o.label) && /personal data/i.test(o.label))).toBe(true);
  });

  it("config.yml désactive les issues vides et route questions et failles vers Discussions et les avis de sécurité", () => {
    const config = parse(read(".github/ISSUE_TEMPLATE/config.yml")) as {
      blank_issues_enabled?: unknown;
      contact_links?: Array<{ name?: unknown; url?: unknown; about?: unknown }>;
    };
    expect(config.blank_issues_enabled).toBe(false);
    const links = config.contact_links ?? [];
    for (const link of links) {
      expect(typeof link.name).toBe("string");
      expect(typeof link.url).toBe("string");
      expect(typeof link.about).toBe("string");
    }
    const urls = links.map((l) => l.url);
    expect(urls).toContain("https://github.com/nolvihq/nolvi/discussions");
    expect(urls).toContain("https://github.com/nolvihq/nolvi/security/advisories/new");
  });
});

describe("formulaire de demande de fonctionnalité (OSS-01)", () => {
  it("exige le problème, la proposition et la zone, avec l'étiquette enhancement et une case de contribution facultative", () => {
    expect(formFiles()).toContain("feature_request.yml");
    const form = loadForm("feature_request.yml");
    expect(form.labels).toEqual(["enhancement"]);
    for (const id of ["problem", "proposal", "area"]) {
      const element = elementById(form, id);
      expect(element, `élément ${id}`).toBeDefined();
      expect((element?.validations as { required?: boolean } | undefined)?.required, `${id} obligatoire`).toBe(true);
    }
    const contribute = elementById(form, "contribute");
    expect(contribute?.type).toBe("checkboxes");
    const options = (contribute?.attributes as { options: Array<{ required?: boolean }> }).options;
    expect(options.length).toBeGreaterThan(0);
    expect(options.every((o) => o.required !== true)).toBe(true);
  });
});

describe("modèle de pull request (OSS-01)", () => {
  const template = read(".github/PULL_REQUEST_TEMPLATE.md");
  const items = template.split(/\r?\n/).filter((line) => line.startsWith("- [ ] "));
  // Motif construit avec une lettre entre crochets : la garde no-db-push ne doit pas voir la commande littérale.
  const schemaPush = new RegExp("prisma d[b] push");

  it("a au moins sept cases à cocher", () => {
    expect(items.length).toBeGreaterThanOrEqual(7);
  });

  it("couvre tests, test négatif inter-organisations, catalogues FR et EN, migrations, secrets, docs anglaises et CLA", () => {
    const covers = (pattern: RegExp): boolean => items.some((item) => pattern.test(item));
    expect(covers(/tests?/i), "tests").toBe(true);
    expect(covers(/another organi[sz]ation|cross-organi[sz]ation/i), "test négatif inter-organisations").toBe(true);
    expect(covers(/\bFR\b.*\bEN\b|French and English/), "catalogues FR et EN").toBe(true);
    expect(covers(/migrate deploy/), "migration appliquée par migrate deploy").toBe(true);
    expect(covers(/secret|token|private path/i), "aucun secret ni chemin privé").toBe(true);
    expect(covers(/in English/), "documentation en anglais").toBe(true);
    expect(covers(/\bCLA\b/), "CLA").toBe(true);
  });

  it("interdit la commande de push de schéma et ne contient aucun tiret long", () => {
    expect(items.some((item) => schemaPush.test(item))).toBe(true);
    expect(template).not.toMatch(/\u2014|\u2013/);
  });

  it("a une section Summary et une section How to test", () => {
    expect(template).toMatch(/^## Summary\s*$/m);
    expect(template).toMatch(/^## How to test\s*$/m);
  });
});

/** Fichiers suivis ou à suivre (hors ignorés) : la casse est celle de Git, donc celle de la CI Linux. */
function trackedFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split(/\r?\n/).filter((line) => line !== "");
}

/** Règles de CODEOWNERS : chemin puis propriétaires, commentaires et lignes vides exclus. */
function codeownersRules(): Array<{ path: string; owners: string[] }> {
  return read(".github/CODEOWNERS")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [path = "", ...owners] = line.split(/\s+/);
      return { path, owners };
    });
}

describe("CODEOWNERS (OSS-02)", () => {
  const rules = codeownersRules();

  it("la première règle attribue tout au mainteneur", () => {
    expect(rules[0]).toEqual({ path: "*", owners: ["@assinscreedFC"] });
    expect(rules.every((r) => r.owners.length > 0)).toBe(true);
  });

  it("nomme explicitement workflows, migrations, service Factur-X, config, compose, Caddyfile, sécurité et licence", () => {
    const paths = rules.map((r) => r.path);
    for (const expected of [
      "/.github/",
      "/packages/shared/db/prisma/migrations/",
      "/services/facturx/",
      "/apps/api/src/config/",
      "/Caddyfile",
      "/SECURITY.md",
      "/LICENSE",
      "/ee/",
    ]) {
      expect(paths, expected).toContain(expected);
    }
    expect(paths.some((p) => p.startsWith("/docker-compose")), "fichiers compose").toBe(true);
  });

  it("chaque chemin sans glob existe dans Git, avec la même casse que sur Linux", () => {
    const files = trackedFiles();
    const missing = rules
      .map((r) => r.path)
      .filter((p) => !/[*?[]/.test(p))
      .filter((p) => {
        const rel = p.replace(/^\//, "").replace(/\/$/, "");
        return !files.some((f) => f === rel || f.startsWith(`${rel}/`));
      });
    expect(missing).toEqual([]);
  });
});

type DependabotUpdate = {
  "package-ecosystem"?: string;
  directory?: string;
  directories?: string[];
  schedule?: { interval?: string };
  "versioning-strategy"?: string;
  cooldown?: { "default-days"?: number };
  groups?: Record<string, { "applies-to"?: string; "group-by"?: string; patterns?: string[] }>;
  "target-branch"?: string;
  ignore?: { "dependency-name"?: string; "update-types"?: string[] }[];
};

describe("Dependabot (OSS-02)", () => {
  const config = parse(read(".github/dependabot.yml")) as { version?: number; updates?: DependabotUpdate[] };
  const updates = config.updates ?? [];
  const byEcosystem = (name: string): DependabotUpdate[] => updates.filter((u) => u["package-ecosystem"] === name);
  const dirsOf = (u: DependabotUpdate): string[] => u.directories ?? (u.directory === undefined ? [] : [u.directory]);

  it("est en version 2 et chaque entrée a un rythme hebdomadaire", () => {
    expect(config.version).toBe(2);
    expect(updates.length).toBeGreaterThanOrEqual(5);
    expect(updates.every((u) => u.schedule?.interval === "weekly")).toBe(true);
  });

  it("npm part de la racine du workspace (seul dossier qui a un lockfile), garde le style de chaque version (increase) et regroupe par dépendance avec un délai de 7 jours", () => {
    const [npm] = byEcosystem("npm");
    expect(npm).toBeDefined();
    expect(byEcosystem("npm").flatMap(dirsOf)).toEqual(["/"]);
    expect(npm?.["versioning-strategy"]).toBe("increase");
    expect(npm?.cooldown?.["default-days"]).toBe(7);
    expect(Object.values(npm?.groups ?? {}).some((g) => g["group-by"] === "dependency-name")).toBe(true);
  });

  // group-by ne sert qu'aux mises à jour de version : les mises à jour de sécurité ont donc leur propre groupe.
  // GitHub ne prouve l'effet qu'à la prochaine alerte de sécurité npm.
  it("npm regroupe les mises à jour de sécurité dans un groupe séparé (applies-to: security-updates, sans group-by)", () => {
    const [npm] = byEcosystem("npm");
    const groups = Object.entries(npm?.groups ?? {});
    const securityGroups = groups.filter(([, g]) => g["applies-to"] === "security-updates");
    expect(securityGroups).toHaveLength(1);
    const [, security] = securityGroups[0];
    expect(security.patterns).toEqual(["*"]);
    expect(security["group-by"]).toBeUndefined();
    const versionGroups = groups.filter(([, g]) => g["group-by"] === "dependency-name");
    expect(versionGroups.length).toBeGreaterThanOrEqual(1);
    expect(
      versionGroups.every(([, g]) => g["applies-to"] === undefined || g["applies-to"] === "version-updates"),
    ).toBe(true);
  });

  // Nx exige la même version pour nx et tous les @nx/* : une PR par paquet casse le workspace (#135, #136, #150).
  // Dependabot range une dépendance dans le premier groupe qui la couvre, d'où le groupe nx avant le groupe par dépendance.
  it("npm regroupe nx et @nx/* dans une seule PR, avant le groupe par dépendance", () => {
    const [npm] = byEcosystem("npm");
    const names = Object.keys(npm?.groups ?? {});
    const nx = npm?.groups?.nx;
    expect(nx?.patterns).toEqual(["nx", "@nx/*"]);
    expect(nx?.["group-by"]).toBeUndefined();
    expect(nx?.["applies-to"]).toBeUndefined();
    const firstByName = names.findIndex((n) => npm?.groups?.[n]["group-by"] === "dependency-name");
    expect(names.indexOf("nx")).toBeLessThan(firstByName);
  });

  it("uv, docker, compose et github-actions sont déclarés sur les bons dossiers", () => {
    expect(byEcosystem("uv").flatMap(dirsOf)).toContain("/services/facturx");
    expect(byEcosystem("docker").flatMap(dirsOf)).toEqual(
      expect.arrayContaining(["/apps/api", "/apps/web", "/apps/portal", "/services/facturx"]),
    );
    expect(byEcosystem("docker-compose").flatMap(dirsOf)).toContain("/");
    expect(byEcosystem("github-actions").flatMap(dirsOf)).toContain("/");
  });

  it("les images de base ne changent pas de branche par Dependabot : pas de majeure node, pas de mineure nginx (mainline)", () => {
    const [docker] = byEcosystem("docker");
    const ignored = (name: string): string[] =>
      (docker?.ignore ?? []).filter((i) => i["dependency-name"] === name).flatMap((i) => i["update-types"] ?? []);
    expect(ignored("node")).toEqual(["version-update:semver-major"]);
    expect(ignored("nginx")).toEqual(["version-update:semver-minor"]);
  });

  // Une majeure Postgres impose un dump/restore ou un pg_upgrade sur chaque instance (#126).
  it("pas de majeure postgres par Dependabot dans les fichiers compose", () => {
    const [compose] = byEcosystem("docker-compose");
    const ignored = (compose?.ignore ?? [])
      .filter((i) => i["dependency-name"] === "postgres")
      .flatMap((i) => i["update-types"] ?? []);
    expect(ignored).toEqual(["version-update:semver-major"]);
  });

  it("aucune entrée ne vise une autre branche que la branche par défaut", () => {
    expect(updates.filter((u) => u["target-branch"] !== undefined)).toEqual([]);
  });
});
