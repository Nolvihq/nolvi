import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "./support/i18n-scan";

// Garde des documents publics (OSS-04, D-07, T-01-29, T-01-30) : aucun chemin privé dans les documents Markdown
// publics, et le guide d'auto-hébergement contient les étapes et les commandes attendues.
// Lecture du système de fichiers et de git seulement : aucune base, aucun réseau, aucun Docker.

// Mêmes motifs que findPrivateReferences de tests/agent-ready.spec.ts. Ils sont recopiés plutôt qu'importés :
// importer un fichier de spec enregistrerait aussi ses suites ici. Le test « motifs alignés » vérifie la copie.
const LEAK_PATTERNS: readonly RegExp[] = [
  /(?<![\w.@-])\/private(?![\w-])/g,
  /(?<![\w.@/-])private\//g,
  /(?<![\w-])\.planning(?![\w-])/g,
];

// Plancher : le balayage ne passe pas à vide si la liste des documents se vide.
const PUBLIC_DOCS_FLOOR = 8;

const ROOT_DOCS = /^(README|CONTRIBUTING|SECURITY|UPGRADE|CODE_OF_CONDUCT|CHANGELOG|RELEASING)\.md$/;

const GUIDE = "docs/self-hosting.md";

// Tirets cadratin et demi-cadratin, interdits dans les documents rédigés par ce plan.
const EM_DASH = String.fromCharCode(0x2014);
const LONG_DASH = new RegExp(`[${EM_DASH}${String.fromCharCode(0x2013)}]`);

export function findPrivateReferences(text: string): string[] {
  const found: string[] = [];
  for (const pattern of LEAK_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const start = Math.max(0, (match.index ?? 0) - 20);
      found.push(text.slice(start, (match.index ?? 0) + match[0].length + 20).replace(/\s+/g, " "));
    }
  }
  return found;
}

function read(path: string): string {
  return readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
}

// Documents Markdown publics suivis par git : un document jamais ajouté n'existe ni sur GitHub ni en CI.
export function publicMarkdown(): string[] {
  const listed = execFileSync("git", ["ls-files", "--cached", "--", "*.md"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return listed
    .split("\n")
    .map((path) => path.trim())
    .filter((path) => ROOT_DOCS.test(path) || path.startsWith("docs/") || path.startsWith(".github/"))
    .filter((path) => existsSync(join(ROOT, path)));
}

// Titres de niveau 2 et 3 d'un document Markdown, hors blocs de code.
export function headings(markdown: string): string[] {
  const found: string[] = [];
  let inFence = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const match = !inFence && /^#{2,3}\s+(.+?)\s*$/.exec(line);
    if (match) found.push(match[1]);
  }
  return found;
}

// Lignes qui portent un tiret long (numéros base 1).
export function longDashLines(markdown: string): number[] {
  return markdown
    .split("\n")
    .flatMap((line, index) => (LONG_DASH.test(line) ? [index + 1] : []));
}

// Lignes qui lancent `docker compose ` sans `-f ` : elles chargeraient l'override de dev, absent d'une installation
// depuis les assets de release. `docker compose version` ne lit aucun fichier compose : seule exception.
export function composeLinesWithoutFile(markdown: string): string[] {
  return markdown
    .split("\n")
    .filter((line) => line.includes("docker compose ") && !line.includes("-f "))
    .filter((line) => line.trim() !== "docker compose version");
}

// Texte d'une section de niveau 2 (du titre au titre de niveau 2 suivant), vide si elle manque.
export function section(markdown: string, title: string): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${title}`);
  if (start === -1) return "";
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

// Lignes des blocs de code ```bash d'un texte Markdown, sans espaces de bord.
export function bashLines(markdown: string): string[] {
  const found: string[] = [];
  let inBash = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*```/.test(line)) {
      inBash = !inBash && /^\s*```bash\s*$/.test(line);
      continue;
    }
    if (inBash) found.push(line.trim());
  }
  return found;
}

const UNTESTED = "# untested by the release smoke";

// Lignes d'exploitation soumises à la parité avec le smoke de release.
export function isOperatorLine(line: string): boolean {
  return (
    line.startsWith("$COMPOSE") ||
    line.startsWith("docker run") ||
    line.startsWith("grep -q '^NOLVI_IMAGE_TAG='") ||
    /pg_dump|pg_restore|dropdb/.test(line)
  );
}

// Lignes de commande du smoke : chaque ligne, plus la commande intérieure d'une substitution `x="$(...)"` (le comptage
// des migrations y est capturé dans une variable).
export function smokeCommands(script: string): Set<string> {
  const commands = new Set<string>();
  for (const raw of script.split("\n")) {
    const line = raw.trim();
    commands.add(line);
    const inner = /="\$\((.*)\)"$/.exec(line);
    if (inner) commands.add(inner[1]);
  }
  return commands;
}

// Lignes d'exploitation du guide absentes du smoke, hors lignes marquées comme non testées.
export function missingFromSmoke(guideLines: readonly string[], script: string): string[] {
  const commands = smokeCommands(script);
  return guideLines.filter((line) => isOperatorLine(line) && !line.includes(UNTESTED) && !commands.has(line));
}

// Secrets dont la valeur d'exemple est refusée en production, lus dans le code de la garde (D-14).
function guardedSecrets(): string[] {
  const source = read("apps/api/src/config/published-secrets.ts");
  const block = /PUBLISHED_SECRET_VALUES[\s\S]*?Object\.freeze\(\{([\s\S]*?)\n\}\);/.exec(source)?.[1] ?? "";
  const keys = [...block.matchAll(/^\s{2}([A-Z][A-Z0-9_]*):/gm)].map((match) => match[1]);
  return source.includes("PUBLISHED_DATABASE_PASSWORDS") ? [...keys, "DATABASE_URL"] : keys;
}

describe("règles des documents publics", () => {
  it("signale un chemin privé, y compris .planning/STATE.md", () => {
    expect(findPrivateReferences("see .planning/STATE.md for details")).toHaveLength(1);
    expect(findPrivateReferences("open private/notes.md")).toHaveLength(1);
    expect(findPrivateReferences("see /private/docs")).toHaveLength(1);
    expect(findPrivateReferences("a privately held key, the private network")).toEqual([]);
  });

  it("garde les mêmes motifs que tests/agent-ready.spec.ts", () => {
    const source = read("tests/agent-ready.spec.ts");
    for (const pattern of LEAK_PATTERNS) expect(source, pattern.source).toContain(`/${pattern.source}/g`);
  });

  it("repère une commande compose sans -f et un tiret long", () => {
    const markdown = ["docker compose up -d", "docker compose -f docker-compose.yml up -d", `a ${EM_DASH} b`].join("\n");
    expect(composeLinesWithoutFile(markdown)).toEqual(["docker compose up -d"]);
    expect(longDashLines(markdown)).toEqual([3]);
  });
});

describe("aucun chemin privé dans les documents publics (T-01-29)", () => {
  const files = publicMarkdown();

  it(`balaie au moins ${PUBLIC_DOCS_FLOOR} documents, dont le guide d'auto-hébergement`, () => {
    expect(files.length).toBeGreaterThanOrEqual(PUBLIC_DOCS_FLOOR);
    for (const path of ["README.md", "CONTRIBUTING.md", "SECURITY.md", "UPGRADE.md", GUIDE]) {
      expect(files, path).toContain(path);
    }
  });

  it("ne trouve aucun chemin .planning, private/ ou /private", () => {
    const leaks = files.flatMap((path) => findPrivateReferences(read(path)).map((excerpt) => `${path} : ${excerpt}`));
    expect(leaks).toEqual([]);
  });
});

describe("guide d'auto-hébergement : du poste vierge au premier compte (OSS-04, D-07)", () => {
  const guide = existsSync(join(ROOT, GUIDE)) ? read(GUIDE) : "";

  it("existe et a les sections du parcours rapide", () => {
    expect(guide, `${GUIDE} manque`).not.toBe("");
    const found = headings(guide);
    for (const heading of ["Prerequisites", "Get the files", "Configure", "Start", "First account"]) {
      expect(found, heading).toContain(heading);
    }
  });

  it("donne une commande à chaque étape", () => {
    for (const command of [
      "node scripts/init-env.mjs",
      "openssl rand",
      "docker compose -f docker-compose.release.yml",
      "docker compose -f docker-compose.yml",
      "logs api",
    ]) {
      expect(guide, command).toContain(command);
    }
  });

  it("passe toujours -f à docker compose (l'override de dev n'est jamais chargé, T-01-30)", () => {
    expect(composeLinesWithoutFile(guide)).toEqual([]);
  });

  it("n'a aucun tiret long", () => {
    expect(longDashLines(guide)).toEqual([]);
  });
});

describe("parité des commandes d'exploitation : règles", () => {
  it("compare les lignes exactes et la commande intérieure d'une substitution", () => {
    const script = ['  $COMPOSE up -d api', '  n="$($COMPOSE exec -T postgres psql -c "select 1")"'].join("\n");
    const guideLines = ["$COMPOSE up -d", "$COMPOSE up -d api", '$COMPOSE exec -T postgres psql -c "select 1"'];
    expect(missingFromSmoke(guideLines, script)).toEqual(["$COMPOSE up -d"]);
  });

  it("laisse passer une ligne marquée comme non testée et ignore les autres commandes", () => {
    expect(missingFromSmoke([`$COMPOSE pull  ${UNTESTED}`, "git checkout v1.3.1", "cp .env backup.env"], "")).toEqual([]);
  });
});

describe("guide d'auto-hébergement : cycle de vie complet (OSS-04)", () => {
  const guide = existsSync(join(ROOT, GUIDE)) ? read(GUIDE) : "";
  const smoke = read("scripts/release-smoke.sh");
  const operations = [...bashLines(section(guide, "Backup and restore")), ...bashLines(section(guide, "Update"))];

  // IN-01 : le script du smoke répète le tag alpine en littéral, mot pour mot comme le guide (parité). Une montée de
  // version qui oublie un des cinq endroits ferait diverger le guide de ce que le smoke éprouve.
  it("utilise un seul tag alpine dans le guide et dans le smoke", () => {
    const tags = (text: string): string[] => [...text.matchAll(/alpine:[0-9][0-9.]*/g)].map((match) => match[0]);

    const all = [...tags(guide), ...tags(smoke)];

    expect(all.length).toBeGreaterThanOrEqual(5);
    expect(new Set(all).size, all.join(" ")).toBe(1);
  });

  // LW-04 : la garde de démarrage de l'api ne voit pas MINIO_ROOT_PASSWORD ; le guide doit dire de le remplacer.
  it("dit que MINIO_ROOT_PASSWORD n'est pas vérifié au démarrage et doit être remplacé", () => {
    const row = guide.split(/\r?\n/).find((line) => line.startsWith("| `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`")) ?? "";

    expect(row).toContain("never sees the password");
    expect(row).toContain("always replace it");
  });

  it("a les sections d'exploitation", () => {
    const found = headings(guide);
    for (const heading of [
      "Required variables",
      "Domain and HTTPS",
      "Client portal",
      "Backup and restore",
      "Update",
      "Uninstall",
      "Known limitations",
      "Troubleshooting",
    ]) {
      expect(found, heading).toContain(heading);
    }
  });

  it("nomme chaque variable exigée au démarrage", () => {
    for (const variable of [
      "DATABASE_URL",
      "BETTER_AUTH_SECRET",
      "STRIPE_SECRET_KEY",
      "PORTAL_JWT_SECRET",
      "WEBHOOK_ENCRYPTION_KEY",
      "POSTGRES_USER",
      "POSTGRES_PASSWORD",
      "POSTGRES_DB",
      "MINIO_ROOT_USER",
      "MINIO_ROOT_PASSWORD",
      "MINIO_ACCESS_KEY",
      "MINIO_SECRET_KEY",
      "MINIO_BUCKET",
      "SIGNING_P12_PATH",
      "SIGNING_P12_PASSPHRASE",
      "BETTER_AUTH_URL",
      "PAYMENT_LINK_SECRET",
    ]) {
      expect(section(guide, "Required variables"), variable).toContain(`\`${variable}\``);
    }
  });

  it("couvre sauvegarde, restauration, portail, version d'image et renvoie à UPGRADE.md", () => {
    expect(guide).toMatch(/pg_dump .*-Fc/);
    for (const token of ["pg_restore", "MINIO_VOLUME", "nolvi-minio.tgz", "PORTAL_APP_URL", "NOLVI_IMAGE_TAG", "](../UPGRADE.md"]) {
      expect(guide, token).toContain(token);
    }
  });

  it("définit COMPOSE, ENV_FILE, MINIO_VOLUME et NEW_TAG comme le smoke", () => {
    const lines = bashLines(section(guide, "Backup and restore"));
    expect(lines).toContain('COMPOSE="docker compose -f docker-compose.release.yml --env-file .env"');
    expect(lines).toContain("ENV_FILE=.env");
    expect(lines.some((line) => /^MINIO_VOLUME=\S+_miniodata\b/.test(line)), "MINIO_VOLUME=<projet>_miniodata").toBe(true);
    expect(lines.some((line) => /^NEW_TAG=\S+/.test(line)), "NEW_TAG=<version>").toBe(true);
  });

  it("ne donne que des commandes jouées par le smoke de release, hors lignes marquées non testées", () => {
    expect(operations.filter(isOperatorLine).length).toBeGreaterThanOrEqual(10);
    expect(missingFromSmoke(operations, smoke)).toEqual([]);
  });

  it("marque comme non testés le pull des images publiées et la mise à jour depuis les sources", () => {
    const untested = operations.filter((line) => line.includes(UNTESTED));
    expect(untested.some((line) => line.startsWith("$COMPOSE pull"))).toBe(true);
    expect(untested.some((line) => line.startsWith("$COMPOSE up -d --build"))).toBe(true);
  });

  it("dit ce que le smoke a joué et prévient que les sauvegardes contiennent des données personnelles", () => {
    expect(guide).toContain("Tested by the release smoke");
    expect(guide).toMatch(/upgrade between two different (released )?versions/);
    expect(guide).toContain("personal data");
  });
});

describe("UPGRADE.md : secrets d'exemple refusés et service portail (D-14)", () => {
  const upgrade = read("UPGRADE.md");
  const refused = section(upgrade, "Example secrets refused in production");

  it("liste chaque secret gardé avec ce que sa rotation invalide", () => {
    const secrets = guardedSecrets();
    expect(secrets).toHaveLength(8);
    for (const secret of secrets) expect(refused, secret).toContain(`| \`${secret}\` |`);
  });

  it("passe toujours un fichier compose ($COMPOSE ou -f) : une installation de release n'a pas de docker-compose.yml (WR-02)", () => {
    expect(composeLinesWithoutFile(upgrade)).toEqual([]);
    expect(bashLines(upgrade).some((line) => line.startsWith("$COMPOSE exec api node apps/api/dist/cli.js reset-password "))).toBe(
      true,
    );
  });

  it("documente le service portal et les ports Caddy", () => {
    const portal = section(upgrade, "Portal service and Caddy ports");
    for (const token of ["portal", "PORTAL_APP_URL", "CADDY_HTTP_PORT", "CADDY_HTTPS_PORT", "CADDY_PORTAL_PORT"]) {
      expect(portal, token).toContain(token);
    }
  });

  it("ne dit plus de copier .env.example tel quel et n'a aucun tiret long", () => {
    expect(upgrade).not.toContain("cp .env.example .env`, then");
    expect(upgrade).toContain("node scripts/init-env.mjs");
    expect(longDashLines(upgrade)).toEqual([]);
  });
});

describe("SECURITY.md : versions maintenues", () => {
  const security = read("SECURITY.md");

  // La ligne maintenue vient de NOLVI_VERSION : la prochaine release mineure fait échouer ce test tant que le tableau
  // de SECURITY.md ne nomme pas la nouvelle ligne.
  it("nomme la ligne de NOLVI_VERSION comme seule ligne de release maintenue, en plus de main", () => {
    const declared = /export const NOLVI_VERSION = "(\d+)\.(\d+)\.\d+[^"]*"/.exec(read("packages/shared/src/version.ts"));
    if (!declared) throw new Error("NOLVI_VERSION introuvable dans packages/shared/src/version.ts");
    const line = `${declared[1]}.${declared[2]}.x`;
    const advice = `mettre à jour Supported Versions dans SECURITY.md au commit de release (ligne attendue : ${line})`;
    const supportedText = section(security, "Supported Versions");
    expect(supportedText, advice).toContain(`latest release line (\`${line}\`)`);
    const rows = supportedText.split("\n").filter((row) => row.trim().startsWith("|"));
    const isYes = (row: string): boolean => row.trim().replace(/\|$/, "").split("|").pop()?.trim() === "Yes";
    const supportedRows = rows.filter(isYes);
    expect(
      supportedRows.some((row) => row.includes(`\`${line}\``)),
      advice,
    ).toBe(true);
    expect(
      supportedRows.filter((row) => !row.includes(`\`${line}\``) && !row.includes("`main`")),
      advice,
    ).toEqual([]);
  });

  it("n'a aucun tiret long", () => {
    expect(longDashLines(security)).toEqual([]);
  });
});

describe("CONTRIBUTING.md : installation en une commande et flux de contribution (OSS-08, D-10)", () => {
  const contributing = read("CONTRIBUTING.md");
  const signPhrase = /custom-pr-sign-comment:\s*(.+?)\s*$/m.exec(read(".github/workflows/cla.yml"))?.[1] ?? "";

  it("a les sections et les étapes du fork au merge", () => {
    const found = headings(contributing);
    for (const heading of ["Development setup", "Running the app", "Tests", "Contribution flow"]) {
      expect(found, heading).toContain(heading);
    }
    const flow = section(contributing, "Contribution flow");
    for (const step of ["Fork", "Branch", "Tests", "Pull request", "CLA", "Review", "Merge"]) {
      expect(headings(flow), step).toContain(step);
    }
  });

  it("donne les commandes de dev, de test et de régénération des notices", () => {
    for (const token of [
      "pnpm dev:setup",
      "--with-facturx",
      "pnpm dev",
      "Node 22",
      "--maxWorkers=",
      "docker rm -f $(docker ps -aq --filter label=org.testcontainers=true)",
      "node scripts/licenses-audit.mjs write",
    ]) {
      expect(contributing, token).toContain(token);
    }
  });

  it("cite la phrase de signature exacte du workflow CLA, le texte du CLA et recheck", () => {
    expect(signPhrase.length).toBeGreaterThan(10);
    const cla = section(contributing, "Contribution flow");
    expect(cla).toContain(signPhrase);
    expect(cla).toContain(".github/CLA.md");
    expect(cla).toContain("recheck");
  });

  it("n'a plus les commandes périmées ni de tiret long", () => {
    expect(contributing).not.toContain("prisma migrate dev");
    expect(contributing).not.toContain("nx serve web");
    expect(contributing).not.toContain("cp .env.example .env");
    expect(longDashLines(contributing)).toEqual([]);
  });
});
