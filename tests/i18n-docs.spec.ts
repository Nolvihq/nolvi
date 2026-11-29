import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ROOT, fileExists, isFrenchCandidate, readText } from "./support/i18n-scan";

// Garde de la documentation du dépôt (I18N-01, D-25) : les documents Markdown et les
// commentaires des gabarits de configuration sont rédigés en anglais. Les citations françaises volontaires (journaux et
// messages d'exploitation que le code émet encore en français, diagnostics persistés) vont dans un bloc de code ou une
// marque « i18n-ignore: ».
// Lecture du système de fichiers et de git seulement : aucune base, aucun réseau.

// Au-delà de ce nombre de lignes de prose française, le document est considéré comme rédigé en français.
const MAX_FRENCH_LINES = 3;

// Plancher : le test ne passe pas à vide si le balayage ne trouve plus les documents.
const MARKDOWN_FLOOR = 20;

// Gabarits de configuration dont les commentaires sont de la documentation d'opérateur (A-B28).
const CONFIG_TEMPLATES: readonly string[] = [
  ".env.example",
  "docker-compose.yml",
  "docker-compose.override.yml",
  "docker-compose.release.yml",
  "Caddyfile",
];

const EXCLUDED_PREFIXES: readonly string[] = [".planning/", "private/"];

export interface FrenchLine {
  readonly line: number;
  readonly text: string;
}

const FENCE = /^\s*(```|~~~)/;

// Texte sans code en ligne ni URL : ce qui est entre accents graves est une citation, pas de la prose. « PAs » (pluriel
// de plateforme agréée) est retiré : en minuscules il est le mot-outil « pas » du détecteur partagé.
const prose = (line: string): string =>
  line.replace(/`[^`]*`/g, " ").replace(/https?:\/\/\S+/g, " ").replace(/\bPAs\b/g, " ");

// Lignes de prose française d'un document Markdown (hors blocs de code, code en ligne et lignes marquées).
export function findFrenchProse(markdown: string): FrenchLine[] {
  const found: FrenchLine[] = [];
  let inFence = false;
  markdown.split(/\r?\n/).forEach((raw, index) => {
    if (FENCE.test(raw)) {
      inFence = !inFence;
      return;
    }
    if (inFence || raw.includes("i18n-ignore:")) return;
    const text = prose(raw).replace(/<!--.*?-->/g, " ").trim();
    if (text !== "" && isFrenchCandidate(text)) found.push({ line: index + 1, text: raw.trim() });
  });
  return found;
}

// Texte d'un commentaire (« # ... » seul sur la ligne, ou en fin de ligne après un espace), null sinon.
export function commentText(line: string): string | null {
  const trimmed = line.trim();
  if (trimmed.startsWith("#")) return trimmed.slice(1);
  const inline = /\s#\s(.*)$/.exec(line);
  return inline ? inline[1] : null;
}

// Commentaires français d'un gabarit de configuration.
export function findFrenchComments(template: string): FrenchLine[] {
  const found: FrenchLine[] = [];
  template.split(/\r?\n/).forEach((raw, index) => {
    if (raw.includes("i18n-ignore:")) return;
    const comment = commentText(raw);
    if (comment !== null && isFrenchCandidate(prose(comment).trim())) found.push({ line: index + 1, text: raw.trim() });
  });
  return found;
}

// Documents Markdown du dépôt, suivis ou non encore ajoutés, hors fichiers ignorés par git (copies de travail, caches).
function markdownFiles(): string[] {
  const listed = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", "*.md"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return listed
    .split("\n")
    .map((path) => path.trim())
    .filter((path) => path !== "" && !EXCLUDED_PREFIXES.some((prefix) => path.startsWith(prefix)) && fileExists(path));
}

const report = (path: string, lines: readonly FrenchLine[]): string[] => lines.map(({ line, text }) => `${path}:${line} ${text}`);

describe("findFrenchProse", () => {
  it("signale une ligne française et laisse passer l'anglais", () => {
    expect(findFrenchProse("Faites une sauvegarde de la base.\nBack up the database first.")).toEqual([
      { line: 1, text: "Faites une sauvegarde de la base." },
    ]);
  });

  it("ignore les blocs de code, le code en ligne, les URL et les lignes marquées", () => {
    const markdown = [
      "```",
      "Mot de passe oublié",
      "```",
      "The log line is `Texte légal indisponible : terms`.",
      "See https://exemple.fr/éxemple for details.",
      "Le texte est volontaire. <!-- i18n-ignore: diagnostic persisté -->",
    ].join("\n");
    expect(findFrenchProse(markdown)).toEqual([]);
  });

  it("lit aussi un fichier à fins de ligne Windows", () => {
    expect(findFrenchProse("Back up first.\r\nVous devez sauvegarder.\r\n")).toHaveLength(1);
  });
});

describe("findFrenchComments", () => {
  it("signale un commentaire français, de ligne ou de fin de ligne, et laisse les valeurs", () => {
    const template = ["# Mot de passe de la base", "POSTGRES_DB=kessel", "port: 80 # écoute HTTP", "# Database password"].join("\n");
    expect(findFrenchComments(template).map(({ line }) => line)).toEqual([1, 3]);
  });

  it("ignore la valeur d'une variable : seuls les commentaires comptent", () => {
    expect(findFrenchComments("PROCESSOR_AI_NAME=Société\n# Declared name")).toEqual([]);
  });
});

describe("documentation du dépôt en anglais (I18N-01, D-25)", () => {
  const files = markdownFiles();

  it(`balaie au moins ${MARKDOWN_FLOOR} documents Markdown`, () => {
    expect(files.length).toBeGreaterThanOrEqual(MARKDOWN_FLOOR);
    expect(files).toContain("UPGRADE.md");
    expect(files).toContain("AGENTS.md");
  });

  it(`n'a pas plus de ${MAX_FRENCH_LINES} lignes de prose française par document`, () => {
    const offenders = files.flatMap((path) => {
      const lines = findFrenchProse(readText(path));
      return lines.length > MAX_FRENCH_LINES ? report(path, lines) : [];
    });
    expect(offenders).toEqual([]);
  });

  it("n'a aucune ligne de prose française dans UPGRADE.md", () => {
    expect(report("UPGRADE.md", findFrenchProse(readText("UPGRADE.md")))).toEqual([]);
  });
});

describe("commentaires des gabarits de configuration en anglais (A-B28)", () => {
  it.each(CONFIG_TEMPLATES)("%s n'a aucun commentaire français", (path) => {
    expect(fileExists(path), `${path} manque`).toBe(true);
    expect(report(path, findFrenchComments(readText(path)))).toEqual([]);
  });
});
