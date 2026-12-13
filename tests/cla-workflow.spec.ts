
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// Gardes du contrôle de CLA (phase 1 v1.4, OSS-08, D-13) : le workflow tourne sous pull_request_target avec un jeton
// en écriture, donc aucun checkout ni étape `run`. Lecture de fichiers uniquement : ni Docker, ni réseau.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

const WORKFLOW_PATH = ".github/workflows/cla.yml";

interface WorkflowStep {
  uses?: string;
  run?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
}
interface WorkflowJob {
  if?: string;
  permissions?: Record<string, string>;
  "timeout-minutes"?: number;
  steps: WorkflowStep[];
}
interface Workflow {
  on: Record<string, { types?: string[] }>;
  permissions: Record<string, string>;
  jobs: Record<string, WorkflowJob>;
}

const workflowText = read(WORKFLOW_PATH);
const workflow = parse(workflowText) as Workflow;
const jobs = Object.values(workflow.jobs);
const claStep = (): WorkflowStep => workflow.jobs.cla.steps[0];

describe("cla.yml : déclencheurs et permissions (D-13)", () => {
  it("sets a reasonable timeout for the CLA job", () => {
    // Arrange
    const timeout = workflow.jobs.cla["timeout-minutes"];

    // Assert
    expect(timeout).toBeGreaterThan(0);
    expect(timeout).toBeLessThanOrEqual(15);
  });

  it("écoute pull_request_target (opened, reopened, closed, synchronize) et issue_comment (created)", () => {
    // Arrange / Act
    const triggers = workflow.on;

    // Assert
    expect(Object.keys(triggers).sort()).toEqual(["issue_comment", "pull_request_target"]);
    expect([...(triggers.pull_request_target.types ?? [])].sort()).toEqual(["closed", "opened", "reopened", "synchronize"]);
    expect(triggers.issue_comment.types).toEqual(["created"]);
  });

  it("n'accorde aucune permission au niveau racine", () => {
    expect(workflow.permissions).toEqual({});
  });

  it("n'a qu'un job, avec exactement les quatre permissions en écriture de l'action", () => {
    expect(jobs).toHaveLength(1);
    expect(workflow.jobs.cla.permissions).toEqual({
      actions: "write",
      contents: "write",
      "pull-requests": "write",
      statuses: "write",
    });
  });

  it("filtre le job sur la phrase de signature, recheck et l'événement pull_request_target", () => {
    // Arrange
    const condition = workflow.jobs.cla.if ?? "";

    // Assert
    expect(condition).toContain(claStep().with?.["custom-pr-sign-comment"]);
    expect(condition).toContain("recheck");
    expect(condition).toContain("pull_request_target");
  });

  it("ignore les pull requests ouvertes par Dependabot et Renovate, jamais web-flow dans l'allowlist", () => {
    // Arrange
    const condition = workflow.jobs.cla.if ?? "";

    // Assert
    expect(condition).toContain("github.event.pull_request.user.login != 'dependabot[bot]'");
    expect(condition).toContain("github.event.pull_request.user.login != 'renovate[bot]'");
    expect(claStep().with?.allowlist ?? "").not.toContain("web-flow");
  });
});

describe("cla.yml : aucun code de pull request exécuté (T-01-17)", () => {
  it("n'a qu'une étape, sans checkout ni run", () => {
    expect(workflow.jobs.cla.steps).toHaveLength(1);
    for (const step of workflow.jobs.cla.steps) {
      expect(step.run).toBeUndefined();
      expect(step.uses ?? "").not.toContain("actions/checkout");
    }
  });

  it("ne référence jamais la tête de la pull request", () => {
    expect(workflowText).not.toContain("github.event.pull_request.head");
  });

  it("n'utilise que le GITHUB_TOKEN automatique", () => {
    // Arrange
    const secrets = workflowText.match(/secrets\.[A-Za-z0-9_]+/g) ?? [];

    // Assert
    expect(claStep().env?.GITHUB_TOKEN).toBe("${{ secrets.GITHUB_TOKEN }}");
    expect(secrets.every((reference) => reference === "secrets.GITHUB_TOKEN")).toBe(true);
  });
});

describe("cla.yml : action épinglée et entrées (T-01-18, D-13)", () => {
  it("épingle l'action par SHA complet de 40 hexadécimaux, avec le commentaire de version sur la même ligne", () => {
    expect(claStep().uses).toMatch(/^contributor-assistant\/github-action@[0-9a-f]{40}$/);
    expect(workflowText).toMatch(/contributor-assistant\/github-action@[0-9a-f]{40} # v2\.6\.1$/m);
  });

  it("range les signatures sur la branche dédiée cla-signatures, sous signatures/v1", () => {
    // Arrange
    const inputs = claStep().with ?? {};

    // Assert
    expect(inputs["path-to-signatures"]).toBe("signatures/v1/cla.json");
    expect(inputs.branch).toBe("cla-signatures");
  });

  it("montre le CLA de la branche main", () => {
    expect(claStep().with?.["path-to-document"]).toBe(
      "https://github.com/nolvihq/nolvi/blob/main/.github/CLA.md",
    );
  });

  it("n'exempte que le propriétaire et les bots de maintenance", () => {
    // Arrange
    const allowlist = (claStep().with?.allowlist ?? "").split(",").map((login) => login.trim());

    // Assert
    expect([...allowlist].sort()).toEqual(
      ["assinscreedFC", "dependabot[bot]", "github-actions[bot]", "renovate[bot]"].sort(),
    );
  });

  it("garde la pull request déverrouillée après le merge", () => {
    expect(String(claStep().with?.["lock-pullrequest-aftermerge"])).toBe("false");
  });
});

describe("CLA.md : texte et parité avec le workflow (D-06, D-13)", () => {
  const cla = read(".github/CLA.md");
  const claLines = cla.split(/\r?\n/);

  it("a les sections attendues et déclare la version v1", () => {
    // Arrange
    const headings = claLines.filter((line) => /^#{1,3} /.test(line)).join("\n");

    // Assert
    for (const title of [
      "Definitions",
      "Copyright license",
      "Patent license",
      "Representations",
      "Entities",
      "No obligation",
      "Governing law",
    ]) {
      expect(headings).toContain(title);
    }
    expect(cla).toContain("Version: v1");
  });

  it("contient verbatim la phrase de signature du workflow", () => {
    // Arrange
    const phrase = claStep().with?.["custom-pr-sign-comment"] ?? "";

    // Assert
    expect(phrase.length).toBeGreaterThan(0);
    expect(cla).toContain(phrase);
  });

  it("nomme l'AGPL-3.0 et le droit de relicencier, dont une licence propriétaire pour /ee", () => {
    expect(cla).toContain("AGPL-3.0");
    expect(cla).toMatch(/relicense/i);
    expect(cla).toMatch(/proprietary/i);
    expect(cla).toContain("`/ee`");
  });

  it("accorde les droits au mainteneur nommé, pas au dépôt", () => {
    expect(cla).toContain('**"Maintainer"** means Anis Hammouche');
    expect(cla).toMatch(/any successor or assign/);
    expect(cla.match(/You grant the Maintainer/g)).toHaveLength(2);
    expect(cla).not.toContain("You grant the Project");
  });

  it("ne porte plus la mention de brouillon en attente de relecture juridique", () => {
    // Arrange
    const top = claLines.slice(0, 8).join("\n");

    // Assert
    expect(top).not.toMatch(/draft/i);
    expect(top).not.toMatch(/legal review/i);
  });

  it("ne contient ni tiret long, ni référence à .planning ou private/", () => {
    expect(cla).not.toContain("\u2014");
    expect(cla).not.toContain("\u2013");
    expect(cla).not.toContain(".planning");
    expect(cla).not.toContain("private/");
  });
});
