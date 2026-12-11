import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { extractChangelogSection, isHighestVersion, normalizeTag } from "../scripts/release.mjs";

// Gardes de la release (phase 1 v1.4, OSS-03) : normalisation du tag (D-11), notes tirées de CHANGELOG.md, parité du
// compose de release avec le compose source (D-17). Lecture de fichiers uniquement : ni Docker, ni réseau.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

type ComposeService = { build?: unknown; image?: string; environment?: Record<string, unknown> };
type ComposeFile = { services: Record<string, ComposeService>; volumes?: Record<string, unknown> };

const readCompose = (rel: string): ComposeFile => parse(read(rel)) as ComposeFile;

describe("normalizeTag (D-11)", () => {
  it("normalise vX.Y et vX.Y.Z en X.Y.Z", () => {
    // Arrange
    const tags = ["v1.3", "v1.3.0", "v10.20.30"];

    // Act
    const versions = tags.map((tag) => normalizeTag(tag));

    // Assert
    expect(versions).toEqual(["1.3.0", "1.3.0", "10.20.30"]);
  });

  it.each(["1.3", "v1", "v1.3.0-rc1", "v1.3.0+build", "", "v1.3; rm -rf /", "v01.4.0", "v1.04.0", "v1.4.00", "v00.1"])(
    "refuse le tag %j",
    (tag) => {
      expect(() => normalizeTag(tag)).toThrow();
    },
  );

  it("accepte un zéro seul comme numéro (v0.9.0, v1.0, v1.4.0)", () => {
    expect(["v0.9.0", "v1.0", "v1.4.0"].map((tag) => normalizeTag(tag))).toEqual(["0.9.0", "1.0.0", "1.4.0"]);
  });
});

describe("isHighestVersion (MD-01, latest)", () => {
  const tags = ["v1.3.0", "v1.4.0", "v1.10.0", "v1.4.0-rc1", "nightly"];

  it("compare numériquement et ignore les tags qui ne sont pas des versions de release", () => {
    expect(isHighestVersion("v1.10.0", tags)).toBe(true);
    expect(isHighestVersion("v1.4.0", tags)).toBe(false);
    expect(isHighestVersion("v1.3.0", tags)).toBe(false);
  });

  it("traite vX.Y et vX.Y.0 comme la même version et accepte un tag absent de la liste", () => {
    expect(isHighestVersion("v1.10", ["v1.10.0"])).toBe(true);
    expect(isHighestVersion("v2.0.0", tags)).toBe(true);
    expect(isHighestVersion("v1.4.0", [])).toBe(true);
  });

  it("refuse un tag qui n'est pas une version de release", () => {
    expect(() => isHighestVersion("v1.4.0-rc1", tags)).toThrow();
  });
});

describe("extractChangelogSection", () => {
  const sample = [
    "# Changelog",
    "",
    "## [Unreleased]",
    "",
    "## [11.3.0] - 2030-01-01",
    "onze",
    "",
    "## [1.3.0-rc1] - 2026-11-01",
    "préversion",
    "",
    "## [1.3.0] - 2026-11-29",
    "",
    "### Added",
    "- trois",
    "",
    "## [1.2.0] — 2026-10-19",
    "",
    "### Added",
    "- deux",
    "",
    "## [1.1.0] — 2026-06-16",
    "",
    "## [1.0.0] — 2026-06-13",
    "- un",
    "",
    "[Unreleased]: https://example.test",
  ].join("\r\n");

  it("rend le corps de la section, titre à tiret simple ou à tiret long, en LF comme en CRLF", () => {
    // Act
    const current = extractChangelogSection(sample, "1.3.0");
    const previous = extractChangelogSection(sample.replace(/\r\n/g, "\n"), "1.2.0");

    // Assert
    expect(current.split(/\r?\n/)).toEqual(["### Added", "- trois"]);
    expect(previous.split(/\r?\n/)).toEqual(["### Added", "- deux"]);
  });

  it("ne confond pas 1.3.0 avec 1.3.0-rc1 ni avec 11.3.0", () => {
    const body = extractChangelogSection(sample, "1.3.0");

    expect(body).not.toContain("préversion");
    expect(body).not.toContain("onze");
  });

  it("échoue sur une section absente ou vide", () => {
    expect(() => extractChangelogSection(sample, "9.9.9")).toThrow();
    expect(() => extractChangelogSection(sample, "1.1.0")).toThrow();
  });

  it("le vrai CHANGELOG.md a une section 1.3.0 non vide et garde la section Unreleased", () => {
    // Arrange
    const changelog = read("CHANGELOG.md");

    // Act
    const body = extractChangelogSection(changelog, "1.3.0");

    // Assert
    expect(body.length).toBeGreaterThan(0);
    expect(changelog).toMatch(/^## \[Unreleased\]\s*$/m);
  });
});

describe("image facturx (D-15)", () => {
  it("copie uv depuis un tag de release épinglé x.y.z, jamais depuis un tag flottant", () => {
    // Arrange : lignes hors commentaires, LF comme CRLF.
    const lines = read("services/facturx/Dockerfile")
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line));

    // Act
    const uvSources = lines.filter((line) => line.includes("ghcr.io/astral-sh/uv"));

    // Assert
    expect(uvSources).toHaveLength(1);
    expect(uvSources[0]).toMatch(/ghcr\.io\/astral-sh\/uv:\d+\.\d+\.\d+\s/);
    expect(lines.filter((line) => /astral-sh\/uv:latest/.test(line))).toEqual([]);
  });
});

describe(".dockerignore (D-15, T-01-39)", () => {
  // Défense en profondeur : les images de release partent d'un worktree propre, mais un build depuis l'arbre
  // de travail ne doit pas non plus embarquer les dossiers privés ni la configuration locale des outils.
  const entries = read(".dockerignore")
    .split(/\r?\n/)
    .map((line) => line.trim());

  it.each([
    "private",
    "_nlnet-grant",
    "_funding-ecosystem",
    "graphify-out",
    ".claude",
    ".gstack",
    ".gsd",
    ".vscode",
    ".github",
    "e2e/artifacts",
    ".planning",
    "tmp",
    ".env",
    "!.env.example",
    "ee",
  ])("liste %s sur une ligne entière", (entry) => {
    expect(entries).toContain(entry);
  });

  // D8, T-02.3-08 : le dossier entreprise ne doit jamais entrer dans le contexte de l'image AGPL publique.
  it("ne ré-inclut pas ee par une ligne de négation", () => {
    expect(entries.filter((line) => line.startsWith("!ee"))).toEqual([]);
  });

  // Docker donne la priorité à <Dockerfile>.dockerignore sur le .dockerignore racine : un tel fichier suivi par Git
  // pourrait ré-inclure ee/ sans que la ligne racine ne le montre. services/facturx/.dockerignore (racine de son propre
  // contexte) n'est pas concerné.
  it("ne suit aucun fichier .dockerignore propre à un Dockerfile", () => {
    const listing = spawnSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    expect(listing.status, `git ls-files a échoué : ${listing.stderr}`).toBe(0);
    const overrides = listing.stdout
      .split(/\r?\n/)
      .filter((file) => /(^|\/)([^/]+\.)?Dockerfile\.dockerignore$/.test(file));
    expect(overrides).toEqual([]);
  });
});

describe("docker-compose.release.yml (D-17)", () => {
  const source = readCompose("docker-compose.yml");
  const release = readCompose("docker-compose.release.yml");

  it("n'a aucune clé build et les mêmes services que docker-compose.yml", () => {
    const withBuild = Object.entries(release.services)
      .filter(([, service]) => service.build !== undefined)
      .map(([name]) => name);

    expect(withBuild).toEqual([]);
    expect(Object.keys(release.services).sort()).toEqual(Object.keys(source.services).sort());
  });

  it("chaque service construit dans le compose source tire l'image publiée de la version NOLVI_IMAGE_TAG", () => {
    const built = Object.entries(source.services).filter(([, service]) => service.build !== undefined);

    expect(built.length).toBeGreaterThan(0);
    for (const [name] of built) {
      expect(release.services[name]?.image, name).toBe(`ghcr.io/nolvihq/nolvi-${name}:\${NOLVI_IMAGE_TAG:-latest}`);
    }
  });

  it("garde les mêmes clés d'environnement pour l'api et les mêmes volumes", () => {
    const keys = (file: ComposeFile): string[] => Object.keys(file.services.api?.environment ?? {}).sort();

    expect(keys(release)).toEqual(keys(source));
    expect(keys(release).length).toBeGreaterThan(0);
    expect(Object.keys(release.volumes ?? {}).sort()).toEqual(Object.keys(source.volumes ?? {}).sort());
  });
});

type WorkflowStep = { name?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, unknown> };
type WorkflowJob = { if?: string; permissions?: Record<string, string>; steps: WorkflowStep[] };
type Workflow = {
  on: { push?: { tags?: string[] }; workflow_dispatch?: { inputs?: Record<string, { type?: string; required?: boolean; default?: unknown }> } };
  permissions?: Record<string, string>;
  jobs: Record<string, WorkflowJob>;
};

describe(".github/workflows/release.yml (D-04)", () => {
  const WORKFLOW = ".github/workflows/release.yml";
  const raw = read(WORKFLOW);
  const workflow = parse(raw) as Workflow;
  const GATE = "vars.NOLVI_RELEASE_PUBLISH == 'true'";
  const PIPELINE = [
    "scripts/release.mjs version",
    "scripts/release.mjs notes",
    "scripts/release-images.sh",
    "scripts/release-smoke.sh",
    "scripts/release-artefacts.sh",
    "scripts/release-artefacts-smoke.sh",
  ];
  const runOf = (job: WorkflowJob): string[] => job.steps.map((step) => step.run ?? "");
  const indexOf = (job: WorkflowJob, needle: string): number => runOf(job).findIndex((run) => run.includes(needle));
  const RELEASE_ENV_ASSET = "nolvi.env.example";
  const inner = (expr: string | undefined): string => (expr ?? "").replace(/^\$\{\{\s*/, "").replace(/\s*\}\}$/, "");

  it("se déclenche sur les tags v* et sur workflow_dispatch (tag requis, publish booléen faux par défaut)", () => {
    const inputs = workflow.on.workflow_dispatch?.inputs ?? {};

    expect(workflow.on.push?.tags).toContain("v*");
    expect(inputs.tag).toMatchObject({ type: "string", required: true });
    expect(inputs.publish).toMatchObject({ type: "boolean", default: false });
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  it("a exactement deux jobs, publish derrière la variable du dépôt et dry-run sur la négation exacte", () => {
    const { "dry-run": dryRun, publish } = workflow.jobs;

    expect(Object.keys(workflow.jobs).sort()).toEqual(["dry-run", "publish"]);
    expect(publish.if).toContain(GATE);
    expect(inner(dryRun.if)).toBe(`!(${inner(publish.if)})`);
    expect(dryRun.permissions).toEqual({ contents: "read" });
    expect(publish.permissions).toEqual({
      contents: "write",
      packages: "write",
      "id-token": "write",
      attestations: "write",
      "artifact-metadata": "write",
    });
  });

  it("publish atteste les quatre images et les artefacts après le push, le dry-run n'atteste rien", () => {
    const { "dry-run": dryRun, publish } = workflow.jobs;
    const push = indexOf(publish, "scripts/release-push.sh");
    const attestations = publish.steps
      .map((step, index) => ({ step, index }))
      .filter(({ step }) => (step.uses ?? "").startsWith("actions/attest@"));
    const images = attestations.map(({ step }) => step.with?.["subject-name"]).filter(Boolean);
    const checksums = attestations.map(({ step }) => step.with?.["subject-checksums"]).filter(Boolean);

    expect(attestations.every(({ index }) => index > push)).toBe(true);
    expect(images.sort()).toEqual(["api", "facturx", "portal", "web"].map((s) => `ghcr.io/nolvihq/nolvi-${s}`));
    expect(attestations.filter(({ step }) => step.with?.["subject-name"]).every(({ step }) => step.with?.["push-to-registry"] === true)).toBe(true);
    expect(checksums).toEqual(["${{ runner.temp }}/artefacts/SHA256SUMS"]);
    expect(JSON.stringify(dryRun)).not.toMatch(/actions\/attest|id-token/);
  });

  it.each(["dry-run", "publish"])("le job %s appelle les mêmes scripts que le dry run local, dans l'ordre", (name) => {
    const job = workflow.jobs[name];

    const positions = PIPELINE.map((needle) => indexOf(job, needle));

    expect(positions.every((position) => position >= 0), positions.join(",")).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("seul publish se connecte à GHCR, crée la release brouillon puis pousse, tout après le smoke", () => {
    const { "dry-run": dryRun, publish } = workflow.jobs;
    const smoke = indexOf(publish, "scripts/release-smoke.sh");
    const artefactsSmoke = indexOf(publish, "scripts/release-artefacts-smoke.sh");
    const login = publish.steps.findIndex((step) => (step.uses ?? "").startsWith("docker/login-action@"));
    const push = indexOf(publish, "scripts/release-push.sh");
    const draft = indexOf(publish, "gh release create");

    expect(JSON.stringify(dryRun)).not.toMatch(/docker\/login-action|release-push\.sh|gh release/);
    expect(draft).toBeGreaterThan(smoke);
    // Les artefacts sont construits et contrôlés avant la création du brouillon qui les joint.
    expect(draft).toBeGreaterThan(artefactsSmoke);
    // MD-01 : le brouillon (qui vérifie le tag) existe avant la première image publique.
    expect(login).toBeGreaterThan(draft);
    expect(push).toBeGreaterThan(login);
  });

  it("ne pousse latest que si la version est la plus haute (MD-01), sous la garde de publication", () => {
    const { publish } = workflow.jobs;
    const latestStep = indexOf(publish, "release.mjs is-latest");
    const pushRun = runOf(publish)[indexOf(publish, "scripts/release-push.sh")];

    expect(latestStep).toBeGreaterThanOrEqual(0);
    expect(latestStep).toBeLessThan(indexOf(publish, "scripts/release-push.sh"));
    expect(pushRun).toContain("--confirm-push");
    expect(pushRun).toMatch(/IS_LATEST"\s*=\s*"true"/);
    expect(pushRun).toContain("--latest");
    // Les tags servent à comparer : le checkout du job publish les récupère.
    expect(publish.steps[0].with?.["fetch-tags"]).toBe(true);
    expect(publish.if).toContain(GATE);
  });

  it("la release brouillon vérifie le tag, prend les notes du CHANGELOG et joint les fichiers d'installation", () => {
    const line = runOf(workflow.jobs.publish).find((run) => run.includes("gh release create")) ?? "";

    for (const part of ["--draft", "--verify-tag", "--notes-file", "docker-compose.release.yml", RELEASE_ENV_ASSET, "Caddyfile"]) {
      expect(line, part).toContain(part);
    }
  });

  it("la création du brouillon joint les artefacts sans Docker, et seul le job publish les envoie", () => {
    const { "dry-run": dryRun, publish } = workflow.jobs;
    const line = runOf(publish).find((run) => run.includes("gh release create")) ?? "";

    expect(line).toContain('"$RUNNER_TEMP/artefacts/"*');
    expect(JSON.stringify(dryRun)).not.toContain("gh release");
    // Les deux jobs écrivent au même endroit : ce que publish joint est ce que le smoke de ce job a contrôlé.
    for (const job of [dryRun, publish]) {
      const build = runOf(job).find((run) => run.includes("scripts/release-artefacts.sh")) ?? "";
      const check = runOf(job).find((run) => run.includes("scripts/release-artefacts-smoke.sh")) ?? "";
      expect(build).toContain('"$RUNNER_TEMP/artefacts"');
      expect(check).toContain('"$RUNNER_TEMP/artefacts"');
    }
  });

  // HR-01 : GitHub renomme un asset dont le nom commence par un point (.env.example devient default.env.example),
  // donc le curl du guide d'installation donnerait 404. Le modèle est copié sous un nom sans point.
  it("aucun asset de la release ne commence par un point, et le guide télécharge exactement ces noms", () => {
    const run = runOf(workflow.jobs.publish).find((text) => text.includes("gh release create")) ?? "";
    const createLine = run.split(/\r?\n/).find((line) => line.includes("gh release create")) ?? "";
    const assets = createLine
      .split(/\s+/)
      .filter((word) => /\.(yml|example)"?$/.test(word) || word.endsWith("Caddyfile") || word.endsWith('Caddyfile"'))
      .map((word) => word.replace(/"/g, "").split("/").pop() ?? "");
    const guide = read("docs/self-hosting.md");
    const downloaded = [...guide.matchAll(/releases\/download\/<version>\/(\S+)/g)].map((match) => match[1]);

    expect(assets.sort()).toEqual(["Caddyfile", "docker-compose.release.yml", RELEASE_ENV_ASSET].sort());
    expect(assets.filter((name) => name.startsWith("."))).toEqual([]);
    expect(run).toContain(`cp .env.example "$RUNNER_TEMP/${RELEASE_ENV_ASSET}"`);
    expect(downloaded.sort()).toEqual(assets.sort());
  });

  it("aucune expression dans un run, actions épinglées par SHA, seul secret GITHUB_TOKEN dans publish", () => {
    const runs = Object.values(workflow.jobs).flatMap(runOf);
    const usesLines = raw.split(/\r?\n/).filter((line) => /^\s*-?\s*uses:/.test(line));
    const secrets = raw.match(/secrets\.[A-Za-z_]+/g) ?? [];

    expect(runs.filter((run) => run.includes("${{"))).toEqual([]);
    expect(usesLines.length).toBeGreaterThan(0);
    for (const line of usesLines) expect(line).toMatch(/@[0-9a-f]{40} # v\d/);
    expect(secrets).toEqual(["secrets.GITHUB_TOKEN"]);
    expect(JSON.stringify(workflow.jobs.publish)).toContain("secrets.GITHUB_TOKEN");
  });
});

describe("publication jamais appelée par le dry run (D-04)", () => {
  const codeLines = (rel: string): string[] =>
    read(rel)
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line));

  it.each([
    "scripts/release-dry-run.sh",
    "scripts/release-smoke.sh",
    "scripts/release-artefacts.sh",
    "scripts/release-artefacts-smoke.sh",
    "scripts/release-api-artefact.sh",
  ])("%s ne pousse ni ne se connecte", (rel) => {
    expect(codeLines(rel).filter((line) => /release-push\.sh|docker push|docker login/.test(line))).toEqual([]);
  });

  it.each([
    [["1.3.0"]],
    [["9.9.9"]],
    [["1.3", "--confirm-push"]],
    [["1.3.0; id", "--confirm-push"]],
    [["1.3.0", "--confirm-push", "--force"]],
    [["1.3.0", "--confirm-push", "--latest", "extra"]],
  ])(
    "scripts/release-push.sh refuse %j (sortie 2, aucun appel docker)",
    (args) => {
      const result = spawnSync("bash", ["scripts/release-push.sh", ...args], { cwd: ROOT, encoding: "utf8" });

      expect(result.status).toBe(2);
      expect(result.stderr).toContain("[release-push] REFUS");
    },
  );
});

describe("scripts de release : listes vides et échecs visibles (LW-02)", () => {
  const code = (rel: string): string =>
    read(rel)
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");

  it("release-smoke.sh ne lit pas la liste des services par substitution de processus, qui avale l'échec de docker", () => {
    const smoke = code("scripts/release-smoke.sh");

    expect(smoke).not.toMatch(/mapfile[^\n]*<\s*<\(/);
    expect(smoke).toMatch(/listed="\$\(docker compose[^\n]*config --services\)" \|\|/);
    expect(smoke).toContain('mapfile -t services <<<"$listed"');
  });

  it("release-dry-run.sh développe le tableau de services sans variable non liée quand il est vide (bash 3.2)", () => {
    const dryRun = code("scripts/release-dry-run.sh");
    const bareExpansions = dryRun.split(/\r?\n/).filter((line) => line.includes('"${services[@]}"') && !line.includes("services[@]+"));

    expect(bareExpansions).toEqual([]);
    expect(dryRun).toContain('${services[@]+"${services[@]}"}');
  });
});
