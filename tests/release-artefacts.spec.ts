import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  artefactFileName,
  checkEntries,
  lockDrift,
  parseTarListing,
  topDir,
  verifyArtefactDir,
  writeChecksums,
} from "../scripts/release-artefacts-check.mjs";

// Garde des artefacts de release sans Docker : noms, règles de contenu des tarballs, SHA256SUMS, parité du lanceur
// natif avec l'entrypoint de l'image, refus du script de construction, littéraux du smoke. Aucun Docker ni réseau :
// les listings de tarball sont des fixtures en mémoire, les sommes sont calculées sur de petits fichiers temporaires.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

// Lignes de code d'un script shell, sans commentaires ni lignes vides (les commentaires citent ce qu'ils interdisent).
const codeLines = (rel: string): string[] =>
  read(rel)
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nolvi-artefacts-spec-"));
  tempDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

type Entry = {
  type: "file" | "dir" | "symlink" | "hardlink" | "special";
  mode: string;
  owner: string;
  size: number;
  path: string;
  target?: string;
  ambiguous?: boolean;
};

const file = (path: string, mode = "-rw-r--r--", owner = "0/0"): Entry => ({ type: "file", mode, owner, size: 10, path });
const dir = (path: string): Entry => ({ type: "dir", mode: "drwxr-xr-x", owner: "0/0", size: 0, path });
const link = (path: string, target: string): Entry => ({
  type: "symlink",
  mode: "lrwxrwxrwx",
  owner: "0/0",
  size: 0,
  path,
  target,
});

const VERSION = "9.9.9";
const API_TOP = `nolvi-api-${VERSION}`;
const DB_PKG = `${API_TOP}/node_modules/.pnpm/@nolvi+db@file+packages+shared+db_abc123/node_modules/@nolvi/db`;

// Une entrée requise par ligne : le libellé est le chemin relatif attendu dans le message d'erreur.
const API_REQUIRED: { label: string; entry: Entry }[] = [
  { label: "start.sh", entry: file(`${API_TOP}/start.sh`, "-rwxr-xr-x") },
  { label: "package.json", entry: file(`${API_TOP}/package.json`) },
  { label: "dist/main.js", entry: file(`${API_TOP}/dist/main.js`) },
  { label: "dist/migrate.js", entry: file(`${API_TOP}/dist/migrate.js`) },
  { label: "dist/cli.js", entry: file(`${API_TOP}/dist/cli.js`) },
  { label: "dist/fr/", entry: file(`${API_TOP}/dist/fr/common.json`) },
  { label: "dist/en/", entry: file(`${API_TOP}/dist/en/common.json`) },
  {
    label: "node_modules/@nolvi/db",
    entry: link(`${API_TOP}/node_modules/@nolvi/db`, "../.pnpm/@nolvi+db@file+packages+shared+db_abc123/node_modules/@nolvi/db"),
  },
  {
    label: ".prisma/client/default.js",
    entry: file(`${API_TOP}/node_modules/.pnpm/@prisma+client@7.8.0_peer1/node_modules/.prisma/client/default.js`),
  },
  {
    label: "prisma/build/index.js",
    entry: file(`${API_TOP}/node_modules/.pnpm/prisma@7.8.0_peer1/node_modules/prisma/build/index.js`),
  },
  {
    label: "schema-engine-debian-openssl-3.0.x",
    entry: file(
      `${API_TOP}/node_modules/.pnpm/@prisma+engines@7.8.0/node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x`,
      "-rwxr-xr-x",
    ),
  },
  { label: "prisma.config.ts", entry: file(`${DB_PKG}/prisma.config.ts`) },
  { label: "prisma/schema.prisma", entry: file(`${DB_PKG}/prisma/schema.prisma`) },
  { label: "prisma/migrations/migration_lock.toml", entry: file(`${DB_PKG}/prisma/migrations/migration_lock.toml`) },
  { label: "prisma/baseline/migrations.txt", entry: file(`${DB_PKG}/prisma/baseline/migrations.txt`) },
  { label: "prisma/baseline/v1.2.schema.prisma", entry: file(`${DB_PKG}/prisma/baseline/v1.2.schema.prisma`) },
];

const apiFixture = (): Entry[] => [dir(API_TOP), dir(`${API_TOP}/dist`), ...API_REQUIRED.map((item) => item.entry)];

describe("artefactFileName et topDir", () => {
  it("nomme le tarball api avec la plateforme et les autres sans", () => {
    // Arrange
    const version = "1.4.0";

    // Act
    const names = (["api", "web", "portal", "facturx"] as const).map((c) => artefactFileName(c, version));

    // Assert
    expect(names).toEqual([
      "nolvi-api-1.4.0-linux-x64.tar.gz",
      "nolvi-web-1.4.0.tar.gz",
      "nolvi-portal-1.4.0.tar.gz",
      "nolvi-facturx-1.4.0.tar.gz",
    ]);
  });

  it("donne un dossier racine unique par composant", () => {
    expect(topDir("api", "1.4.0")).toBe("nolvi-api-1.4.0");
    expect(topDir("web", "1.4.0")).toBe("nolvi-web-1.4.0");
    expect(topDir("portal", "1.4.0")).toBe("nolvi-portal-1.4.0");
    expect(topDir("facturx", "1.4.0")).toBe("nolvi-facturx-1.4.0");
  });

  it("accepte le marqueur ${NOLVI_VERSION} utilisé par le guide", () => {
    expect(artefactFileName("api", "${NOLVI_VERSION}")).toBe("nolvi-api-${NOLVI_VERSION}-linux-x64.tar.gz");
  });

  it.each(["1.4", "v1.4.0", "1.4.0-rc1", "", "1.4.0; rm -rf /", "1.4.x"])("refuse la version %j", (version) => {
    expect(() => artefactFileName("api", version)).toThrow();
    expect(() => topDir("api", version)).toThrow();
  });

  it("refuse un composant inconnu", () => {
    expect(() => artefactFileName("worker", "1.4.0")).toThrow();
    expect(() => topDir("worker", "1.4.0")).toThrow();
  });
});

describe("parseTarListing", () => {
  it("lit un fichier, un dossier et un lien symbolique du listing GNU tar", () => {
    // Arrange
    const text = [
      "drwxr-xr-x 0/0               0 2026-12-04 10:00 nolvi-api-9.9.9/dist/",
      "-rwxr-xr-x 0/0            1234 2026-12-04 10:00 nolvi-api-9.9.9/start.sh",
      "lrwxrwxrwx 0/0               0 2026-12-04 10:00 nolvi-api-9.9.9/node_modules/@nolvi/db -> ../.pnpm/db",
      "",
    ].join("\n");

    // Act
    const entries = parseTarListing(text);

    // Assert
    expect(entries).toEqual([
      { type: "dir", mode: "drwxr-xr-x", owner: "0/0", size: 0, path: "nolvi-api-9.9.9/dist" },
      { type: "file", mode: "-rwxr-xr-x", owner: "0/0", size: 1234, path: "nolvi-api-9.9.9/start.sh" },
      {
        type: "symlink",
        mode: "lrwxrwxrwx",
        owner: "0/0",
        size: 0,
        path: "nolvi-api-9.9.9/node_modules/@nolvi/db",
        target: "../.pnpm/db",
      },
    ]);
  });

  it("garde les espaces d'un nom de fichier et lit un lien dur", () => {
    const entries = parseTarListing(
      [
        "-rw-r--r-- 0/0              10 2026-12-04 10:00 nolvi-web-9.9.9/a b.txt",
        "hrw-r--r-- 0/0               0 2026-12-04 10:00 nolvi-web-9.9.9/c link to nolvi-web-9.9.9/a b.txt",
      ].join("\n"),
    );

    expect(entries[0].path).toBe("nolvi-web-9.9.9/a b.txt");
    expect(entries[1]).toMatchObject({ type: "hardlink", path: "nolvi-web-9.9.9/c", target: "nolvi-web-9.9.9/a b.txt" });
  });

  it("marque ambigu un lien dont le nom ou la cible contient un séparateur de plus", () => {
    const entries = parseTarListing(
      [
        "lrwxrwxrwx 0/0               0 2026-12-04 10:00 nolvi-api-9.9.9/a -> b -> ../../x",
        "-rw-r--r-- 0/0              10 2026-12-04 10:00 nolvi-api-9.9.9/c -> d",
        "lrwxrwxrwx 0/0               0 2026-12-04 10:00 nolvi-api-9.9.9/e -> f",
      ].join("\n"),
    );

    expect(entries.map((entry) => Boolean(entry.ambiguous))).toEqual([true, true, false]);
  });

  it("échoue sur une ligne qu'il ne comprend pas plutôt que de l'ignorer", () => {
    expect(() => parseTarListing("n'importe quoi")).toThrow(/illisible/);
  });
});

describe("checkEntries api", () => {
  it("ne signale rien pour un listing complet", () => {
    expect(checkEntries("api", VERSION, apiFixture())).toEqual([]);
  });

  it.each(API_REQUIRED.map((item) => item.label))("signale l'entrée requise absente : %s", (label) => {
    // Arrange
    const required = API_REQUIRED.find((item) => item.label === label);
    const entries = apiFixture().filter((entry) => entry !== required?.entry);

    // Act
    const problems = checkEntries("api", VERSION, entries);

    // Assert
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(label);
  });

  it("exige le bit d'exécution sur start.sh", () => {
    const entries = apiFixture().map((entry) =>
      entry.path === `${API_TOP}/start.sh` ? file(entry.path, "-rw-r--r--") : entry,
    );

    const problems = checkEntries("api", VERSION, entries);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/start\.sh.*exécution/);
  });

  it.each([
    ["src/", dir(`${API_TOP}/src`)],
    [".env.example", file(`${API_TOP}/.env.example`)],
    ["Dockerfile", file(`${API_TOP}/Dockerfile`)],
  ])("refuse une entrée de premier niveau inattendue : %s", (name, extra) => {
    const problems = checkEntries("api", VERSION, [...apiFixture(), extra]);

    expect(problems.some((p) => p.includes(name.replace(/\/$/, "")))).toBe(true);
  });

  it.each([
    "nx@22.0.0_abc",
    "vitest@4.0.0_def",
    "@vitest+coverage-v8@4.0.0",
    "eslint@9.0.0",
    "@playwright+test@1.50.0",
    "prettier@3.0.0",
    "testcontainers@11.0.0",
  ])("refuse l'arbre de développement : %s", (pkg) => {
    const entries = [...apiFixture(), file(`${API_TOP}/node_modules/.pnpm/${pkg}/node_modules/x/index.js`)];

    const problems = checkEntries("api", VERSION, entries);

    expect(problems.some((p) => p.includes("arbre de développement"))).toBe(true);
  });
});

describe("checkEntries, règles communes", () => {
  const withExtra = (...extra: Entry[]): string[] => checkEntries("api", VERSION, [...apiFixture(), ...extra]);

  it("refuse un chemin absolu, un segment .. et une entrée hors du dossier racine", () => {
    expect(withExtra(file("/etc/passwd")).some((p) => p.includes("absolu"))).toBe(true);
    expect(withExtra(file(`${API_TOP}/dist/../../evil`)).some((p) => p.includes(".."))).toBe(true);
    expect(withExtra(file("autre/start.sh")).some((p) => p.includes("hors de"))).toBe(true);
    expect(withExtra(file(`${API_TOP}-x/start.sh`)).some((p) => p.includes("hors de"))).toBe(true);
  });

  it("refuse un propriétaire autre que 0/0", () => {
    const problems = withExtra(file(`${API_TOP}/dist/extra.js`, "-rw-r--r--", "1000/1000"));

    expect(problems.some((p) => p.includes("propriétaire"))).toBe(true);
  });

  it("refuse un lien symbolique absolu ou qui sort du dossier racine, accepte un lien interne", () => {
    expect(withExtra(link(`${API_TOP}/node_modules/a`, "/usr/bin/node")).some((p) => p.includes("lien"))).toBe(true);
    expect(withExtra(link(`${API_TOP}/node_modules/b`, "../../../etc")).some((p) => p.includes("lien"))).toBe(true);
    expect(withExtra(link(`${API_TOP}/node_modules/c`, "../dist/main.js"))).toEqual([]);
  });

  it("refuse un fichier .env* sauf *.example, même sous node_modules", () => {
    expect(withExtra(file(`${API_TOP}/node_modules/x/.env`)).some((p) => p.includes(".env"))).toBe(true);
    expect(withExtra(file(`${API_TOP}/node_modules/x/.env.local`)).some((p) => p.includes(".env"))).toBe(true);
    expect(withExtra(file(`${API_TOP}/node_modules/x/.env.example`))).toEqual([]);
  });

  it("refuse un segment .git partout", () => {
    expect(withExtra(file(`${API_TOP}/node_modules/x/.git/config`)).some((p) => p.includes(".git"))).toBe(true);
    expect(withExtra(file(`${API_TOP}/node_modules/x/.github/ci.yml`))).toEqual([]);
  });

  it.each(["a.pem", "a.key", "a.p12", "a.pfx", "a.crt", "a.jks"])(
    "refuse le fichier de clé ou de certificat %s hors de node_modules et l'accepte dedans",
    (name) => {
      expect(withExtra(file(`${API_TOP}/dist/${name}`)).some((p) => p.includes("clé ou certificat"))).toBe(true);
      expect(withExtra(file(`${API_TOP}/node_modules/x/${name}`))).toEqual([]);
    },
  );

  it.each(["private", ".planning", "_nlnet-grant", "_funding-ecosystem", ".claude", "graphify-out"])(
    "refuse le dossier privé %s hors de node_modules",
    (segment) => {
      expect(withExtra(file(`${API_TOP}/dist/${segment}/x.txt`)).some((p) => p.includes("dossier privé"))).toBe(true);
    },
  );

  it("refuse une clé ou un dossier privé dans la copie d'un paquet du dépôt (@nolvi/*) sous node_modules", () => {
    const db = `${API_TOP}/node_modules/.pnpm/@nolvi+db@file+packages+shared+db/node_modules/@nolvi/db`;

    expect(withExtra(file(`${db}/certs/signing.p12`)).some((p) => p.includes("clé ou certificat"))).toBe(true);
    expect(withExtra(file(`${db}/private/notes.md`)).some((p) => p.includes("dossier privé"))).toBe(true);
  });

  it.each([
    ["setuid", "-rwsr-xr-x"],
    ["setgid", "-rwxr-sr-x"],
    ["sticky", "drwxrwxrwt"],
  ])("refuse le bit %s", (_bit, mode) => {
    expect(withExtra(file(`${API_TOP}/dist/x`, mode)).some((p) => p.includes("setuid, setgid ou sticky"))).toBe(true);
  });

  it("refuse un fichier en écriture pour tous, pas un lien symbolique", () => {
    expect(withExtra(file(`${API_TOP}/dist/x`, "-rw-rw-rw-")).some((p) => p.includes("écriture pour tous"))).toBe(true);
    expect(withExtra(link(`${API_TOP}/node_modules/c`, "../dist/main.js"))).toEqual([]);
  });

  it("refuse un lien qui passe par un autre lien pour sortir du dossier racine", () => {
    // p -> . puis p/q -> .. : lexicalement dans le dossier racine, en réalité au-dessus du dossier d'extraction.
    const chained = withExtra(link(`${API_TOP}/p`, "."), link(`${API_TOP}/p/q`, ".."));
    // r -> dist puis s -> r/../.. : la cible traverse le lien r.
    const throughTarget = withExtra(link(`${API_TOP}/r`, "dist"), link(`${API_TOP}/s`, "r/../.."));

    expect(chained.some((p) => p.includes("passant par un lien symbolique"))).toBe(true);
    expect(throughTarget.some((p) => p.includes("passant par un lien symbolique"))).toBe(true);
  });

  it('refuse un segment "." ou vide, qui cacherait un lien au contrôle', () => {
    expect(withExtra(link(`${API_TOP}/./p`, ".")).some((p) => p.includes('segment "."'))).toBe(true);
    expect(withExtra(file(`${API_TOP}//dist/x.js`)).some((p) => p.includes('segment "."'))).toBe(true);
  });

  it("refuse un lien dur vers un lien symbolique et un passage par un lien qui ne diffère que par la casse", () => {
    const viaHardlink: Entry = { ...link(`${API_TOP}/h`, `${API_TOP}/s`), type: "hardlink", mode: "hrwxrwxrwx" };
    const hardlinked = withExtra(link(`${API_TOP}/s`, "."), viaHardlink, link(`${API_TOP}/h/q`, ".."));
    const byCase = withExtra(link(`${API_TOP}/A`, "."), link(`${API_TOP}/a/q`, ".."));

    expect(hardlinked.some((p) => p.includes("lien dur vers un lien symbolique"))).toBe(true);
    expect(byCase.some((p) => p.includes("passant par un lien symbolique"))).toBe(true);
  });

  it.each([".npmrc", ".netrc", "id_rsa", "id_ed25519"])(
    "refuse le fichier d'identifiants %s hors d'un paquet tiers et l'accepte dedans",
    (name) => {
      expect(withExtra(file(`${API_TOP}/dist/${name}`)).some((p) => p.includes("identifiants"))).toBe(true);
      expect(withExtra(file(`${API_TOP}/node_modules/x/${name}`))).toEqual([]);
    },
  );

  it("refuse une entrée ambiguë du listing", () => {
    const ambiguous: Entry = { ...link(`${API_TOP}/a`, "b -> ../../x"), ambiguous: true };

    expect(withExtra(ambiguous).some((p) => p.includes("ambigu"))).toBe(true);
  });

  it("refuse un fichier spécial (périphérique, fifo)", () => {
    const special: Entry = { type: "special", mode: "crw-rw-rw-", owner: "0/0", size: 0, path: `${API_TOP}/dist/null` };

    expect(withExtra(special).some((p) => p.includes("type d'entrée"))).toBe(true);
  });
});

describe("checkEntries web et portal", () => {
  const staticFixture = (component: "web" | "portal"): Entry[] => {
    const top = `nolvi-${component}-${VERSION}`;
    return [dir(top), dir(`${top}/assets`), file(`${top}/index.html`), file(`${top}/assets/index-4f2a.js`)];
  };

  it.each(["web", "portal"] as const)("ne signale rien pour une racine statique complète (%s)", (component) => {
    expect(checkEntries(component, VERSION, staticFixture(component))).toEqual([]);
  });

  it.each(["web", "portal"] as const)("exige index.html et au moins un assets/*.js (%s)", (component) => {
    // Arrange
    const withoutIndex = staticFixture(component).filter((entry) => !entry.path.endsWith("index.html"));
    const withoutScript = staticFixture(component).filter((entry) => !entry.path.endsWith(".js"));

    // Act
    const noIndex = checkEntries(component, VERSION, withoutIndex);
    const noScript = checkEntries(component, VERSION, withoutScript);

    // Assert
    expect(noIndex).toHaveLength(1);
    expect(noIndex[0]).toContain("index.html");
    expect(noScript).toHaveLength(1);
    expect(noScript[0]).toContain("assets/*.js");
  });

  it.each(["web", "portal"] as const)("refuse la page 50x.html de nginx (%s)", (component) => {
    const entries = [...staticFixture(component), file(`nolvi-${component}-${VERSION}/50x.html`)];

    expect(checkEntries(component, VERSION, entries).some((p) => p.includes("50x.html"))).toBe(true);
  });

  it.each(["web", "portal"] as const)("refuse un fichier de premier niveau hors index.html et assets (%s)", (component) => {
    const entries = [...staticFixture(component), file(`nolvi-${component}-${VERSION}/config.json`)];

    expect(checkEntries(component, VERSION, entries)).toEqual([
      "entrée de premier niveau inattendue : config.json (autorisés : index.html, assets)",
    ]);
  });

  it("applique aussi les règles communes (fichier .env refusé)", () => {
    const entries = [...staticFixture("web"), file(`nolvi-web-${VERSION}/.env`)];

    expect(checkEntries("web", VERSION, entries).some((p) => p.includes(".env"))).toBe(true);
  });
});

describe("checkEntries facturx", () => {
  const FX_TOP = `nolvi-facturx-${VERSION}`;
  const fxFixture = (): Entry[] => [
    dir(FX_TOP),
    dir(`${FX_TOP}/app`),
    dir(`${FX_TOP}/app/templates`),
    file(`${FX_TOP}/app/main.py`),
    file(`${FX_TOP}/app/templates/invoice.html.j2`),
    file(`${FX_TOP}/pyproject.toml`),
    file(`${FX_TOP}/uv.lock`),
    file(`${FX_TOP}/.python-version`),
  ];

  it("ne signale rien pour une source complète", () => {
    expect(checkEntries("facturx", VERSION, fxFixture())).toEqual([]);
  });

  it.each(["app/main.py", "app/templates/invoice.html.j2", "pyproject.toml", "uv.lock", ".python-version"])(
    "signale l'entrée requise absente : %s",
    (rel) => {
      const entries = fxFixture().filter((entry) => entry.path !== `${FX_TOP}/${rel}`);

      const problems = checkEntries("facturx", VERSION, entries);

      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(rel);
    },
  );

  it.each([
    ["tests/", file(`${FX_TOP}/tests/test_cii.py`)],
    [".venv/", file(`${FX_TOP}/.venv/pyvenv.cfg`)],
    ["__pycache__", file(`${FX_TOP}/app/__pycache__/main.cpython-312.pyc`)],
  ])("refuse %s", (name, extra) => {
    const problems = checkEntries("facturx", VERSION, [...fxFixture(), extra]);

    expect(problems.some((p) => p.includes(name.replace(/\/$/, "")))).toBe(true);
  });
});

describe("writeChecksums et verifyArtefactDir", () => {
  const names = (v: string): string[] => [
    artefactFileName("api", v),
    artefactFileName("web", v),
    artefactFileName("portal", v),
    artefactFileName("facturx", v),
  ];

  function populated(): string {
    const target = tempDir();
    for (const name of names(VERSION)) writeFileSync(join(target, name), `contenu de ${name}`);
    writeChecksums(target);
    return target;
  }

  it("écrit une ligne par tarball, triée par nom, au format sha256sum", () => {
    // Arrange
    const target = tempDir();
    for (const name of names(VERSION)) writeFileSync(join(target, name), `contenu de ${name}`);

    // Act
    writeChecksums(target);

    // Assert
    const lines = readFileSync(join(target, "SHA256SUMS"), "utf8").trimEnd().split("\n");
    expect(lines.map((l) => l.slice(66))).toEqual([...names(VERSION)].sort());
    for (const line of lines) expect(line).toMatch(/^[0-9a-f]{64} {2}nolvi-[a-z]+-/);
  });

  it("calcule le même condensat que sha256sum", () => {
    const target = tempDir();
    writeFileSync(join(target, "nolvi-web-9.9.9.tar.gz"), "abc");
    writeChecksums(target);

    expect(readFileSync(join(target, "SHA256SUMS"), "utf8")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  nolvi-web-9.9.9.tar.gz\n",
    );
  });

  it("passe sur un dossier complet", () => {
    expect(verifyArtefactDir(VERSION, populated(), ["api", "web", "portal", "facturx"])).toEqual([]);
  });

  it("échoue sur un octet modifié", () => {
    const target = populated();
    writeFileSync(join(target, artefactFileName("web", VERSION)), "contenu modifié");

    const problems = verifyArtefactDir(VERSION, target, ["api", "web", "portal", "facturx"]);

    expect(problems.some((p) => p.includes("nolvi-web-9.9.9.tar.gz") && p.includes("condensat"))).toBe(true);
  });

  it("échoue quand un tarball manque dans SHA256SUMS", () => {
    const target = populated();
    const sums = readFileSync(join(target, "SHA256SUMS"), "utf8")
      .split("\n")
      .filter((l) => l && !l.includes("portal"));
    writeFileSync(join(target, "SHA256SUMS"), `${sums.join("\n")}\n`);

    const problems = verifyArtefactDir(VERSION, target, ["api", "web", "portal", "facturx"]);

    expect(problems.some((p) => p.includes("nolvi-portal-9.9.9.tar.gz") && p.includes("SHA256SUMS"))).toBe(true);
  });

  it("échoue sur une ligne pour un fichier absent", () => {
    const target = populated();
    rmSync(join(target, artefactFileName("facturx", VERSION)));

    const problems = verifyArtefactDir(VERSION, target, ["api", "web", "portal", "facturx"]);

    expect(problems.some((p) => p.includes("nolvi-facturx-9.9.9.tar.gz"))).toBe(true);
  });

  it("échoue sur un fichier en trop", () => {
    const target = populated();
    writeFileSync(join(target, "notes.txt"), "oubli");

    const problems = verifyArtefactDir(VERSION, target, ["api", "web", "portal", "facturx"]);

    expect(problems.some((p) => p.includes("notes.txt") && p.includes("inattendu"))).toBe(true);
  });

  it("échoue quand un tarball attendu manque, et n'en attend qu'un pour un seul composant", () => {
    const target = populated();
    rmSync(join(target, artefactFileName("api", VERSION)));
    writeChecksums(target);

    expect(verifyArtefactDir(VERSION, target, ["api", "web", "portal", "facturx"]).some((p) => p.includes("nolvi-api-9.9.9"))).toBe(
      true,
    );
    expect(verifyArtefactDir(VERSION, target, ["web", "portal", "facturx"])).toEqual([]);
  });

  it("échoue sans fichier SHA256SUMS", () => {
    const target = populated();
    rmSync(join(target, "SHA256SUMS"));

    expect(verifyArtefactDir(VERSION, target, ["api", "web", "portal", "facturx"]).some((p) => p.includes("SHA256SUMS"))).toBe(true);
  });
});

describe("lockDrift : arbre de pnpm deploy contre pnpm-lock.yaml", () => {
  const lock = (...entries: [string, string][]): string =>
    [
      "lockfileVersion: '9.0'",
      "",
      "importers:",
      "",
      "  .: {}",
      "",
      "packages:",
      "",
      ...entries.flatMap(([key, resolution]) => [`  '${key}':`, `    resolution: {${resolution}}`, ""]),
      "snapshots:",
      "",
      "  'a@1.0.0': {}",
      "",
    ].join("\n");
  const ROOT_LOCK = lock(["a@1.0.0", "integrity: sha512-AAA"], ["@scope/b@2.0.0", "integrity: sha512-BBB"]);

  it("ne signale rien quand chaque paquet déployé est dans le lockfile à la même intégrité", () => {
    const deployed = lock(
      ["a@1.0.0", "integrity: sha512-AAA"],
      ["@nolvi/db@file:packages/shared/db", "directory: packages/shared/db, type: directory"],
    );

    expect(lockDrift(deployed, ROOT_LOCK, ["a@1.0.0", "@scope+b@2.0.0_abc", "@nolvi+db@file+packages+shared+db"])).toEqual(
      [],
    );
  });

  it("signale un paquet absent du lockfile, dans lock.yaml comme dans le store", () => {
    const deployed = lock(["a@1.0.0", "integrity: sha512-AAA"], ["left-pad@1.3.0", "integrity: sha512-LLL"]);

    const problems = lockDrift(deployed, ROOT_LOCK, ["a@1.0.0", "left-pad@1.3.0"]);

    expect(problems.filter((p) => p.includes("left-pad@1.3.0"))).toHaveLength(2);
  });

  it("signale une intégrité différente et un lock.yaml de deploy vide", () => {
    expect(lockDrift(lock(["a@1.0.0", "integrity: sha512-XXX"]), ROOT_LOCK, [])).toEqual([
      "intégrité différente de pnpm-lock.yaml : a@1.0.0",
    ]);
    expect(lockDrift("lockfileVersion: '9.0'\n", ROOT_LOCK, []).some((p) => p.includes("vide"))).toBe(true);
  });

  it("accepte un dossier de store au nom tronqué quand une entrée de lock.yaml commence par ce nom", () => {
    const deployed = lock(["a@1.0.0", "integrity: sha512-AAA"], ["@scope/b@2.0.0", "integrity: sha512-BBB"]);

    expect(lockDrift(deployed, ROOT_LOCK, ["@scope+b@2_546ddd"])).toEqual([]);
  });

  it("signale un dossier de store illisible qu'aucune entrée de lock.yaml ne couvre", () => {
    const deployed = lock(["a@1.0.0", "integrity: sha512-AAA"]);

    expect(lockDrift(deployed, ROOT_LOCK, ["evil-pkg@1.0.0+build_546ddd"])).toEqual([
      "dossier du store sans entrée dans lock.yaml du deploy : evil-pkg@1.0.0+build_546ddd",
    ]);
  });
});

describe("start.sh : boucle de migrations exécutée avec un node factice", () => {
  // Arbre minimal du tarball : start.sh, node_modules/@nolvi/db, dist/. Le faux node lit la suite de codes de sortie
  // de migrate.js dans FAKE_CODES et note chaque appel ; main.js répond 0.
  function runStart(codes: string): { status: number | null; calls: string[]; output: string } {
    const top = tempDir();
    mkdirSync(join(top, "node_modules", "@nolvi", "db"), { recursive: true });
    mkdirSync(join(top, "dist"));
    writeFileSync(join(top, "start.sh"), read("scripts/release-api-start.sh"));
    const bin = join(top, "fakebin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "node"),
      [
        "#!/bin/sh",
        'echo "$1" >> "$FAKE_LOG"',
        'case "$1" in',
        "  *main.js) exit 0 ;;",
        "esac",
        'n=$(grep -c migrate "$FAKE_LOG")',
        'code=$(echo "$FAKE_CODES" | cut -d" " -f"$n")',
        'exit "${code:-1}"',
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const log = join(top, "calls.log");
    writeFileSync(log, "");
    const result = spawnSync("sh", [join(top, "start.sh").replace(/\\/g, "/")], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`, FAKE_CODES: codes, FAKE_LOG: log },
    });
    const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => line.replace(/^.*\//, ""));
    return { status: result.status, calls, output: `${result.stdout}${result.stderr}` };
  }

  it("démarre l'API après une passe réussie", () => {
    const { status, calls } = runStart("0");

    expect(status).toBe(0);
    expect(calls).toEqual(["migrate.js", "main.js"]);
  });

  it.each([
    ["2", 2],
    ["3", 3],
  ])("s'arrête sans relance sur le code %s", (code, expected) => {
    const { status, calls } = runStart(code);

    expect(status).toBe(expected);
    expect(calls).toEqual(["migrate.js"]);
  });

  it("relance après un autre code en affichant ce code, puis démarre", () => {
    const { status, calls, output } = runStart("1 0");

    expect(status).toBe(0);
    expect(calls).toEqual(["migrate.js", "migrate.js", "main.js"]);
    expect(output).toContain("(code 1)");
  });
});

describe("lanceur natif et entrypoint de l'image", () => {
  const launcher = (): string => codeLines("scripts/release-api-start.sh").join("\n");
  const entrypoint = (): string => codeLines("apps/api/docker-entrypoint.sh").join("\n");

  // Corps de la branche `if [ "$code" -eq N ]; then ... fi`.
  const branch = (text: string, code: number): string => {
    const match = new RegExp(`-eq ${code} \\]; then\\n([\\s\\S]*?)\\n\\s*fi\\n`).exec(text);
    expect(match, `branche code ${code} introuvable`).not.toBeNull();
    return match?.[1] ?? "";
  };

  it.each([
    ["lanceur", launcher],
    ["entrypoint", entrypoint],
  ])("%s : même boucle de 8 passes, code 2 et code 3 sans relance, migrate avant main", (_name, source) => {
    // Arrange
    const text = source();

    // Act
    const loop = text.includes("for attempt in 1 2 3 4 5 6 7 8");

    // Assert
    expect(loop).toBe(true);
    expect(branch(text, 2)).toMatch(/exit 2$/m);
    expect(branch(text, 3)).toMatch(/exit 3$/m);
    expect(branch(text, 2)).not.toMatch(/continue|break/);
    expect(branch(text, 3)).not.toMatch(/continue|break/);
    expect(text.indexOf("migrate.js")).toBeGreaterThan(-1);
    expect(text.indexOf("migrate.js")).toBeLessThan(text.indexOf("exec node"));
    expect(text).toMatch(/exec node .*main\.js/);
  });

  it("le lanceur n'écrit aucun chemin de l'image dans son code", () => {
    expect(launcher()).not.toMatch(/\/app\b/);
  });

  it("le lanceur est du sh POSIX avec set -e et ne lit aucun fichier d'environnement", () => {
    const first = read("scripts/release-api-start.sh").split("\n")[0];

    expect(first).toBe("#!/bin/sh");
    expect(launcher()).toMatch(/^set -e$/m);
    expect(launcher()).not.toMatch(/\.env|source |^\s*\. /m);
  });

  it("le lanceur fixe NODE_ENV par défaut et dérive DB_PACKAGE_DIR du realpath de node_modules/@nolvi/db", () => {
    const text = launcher();

    expect(text).toMatch(/NODE_ENV="\$\{NODE_ENV:-production\}"/);
    expect(text).toMatch(/export NODE_ENV/);
    expect(text).toMatch(/realpath ".*node_modules\/@nolvi\/db"/);
    expect(text).toMatch(/export DB_PACKAGE_DIR=/);
    expect(text).not.toMatch(/PRISMA_BIN/);
  });

  it("le lanceur affiche la ligne de convergence que le smoke attend", () => {
    expect(launcher()).toContain('echo "[start] migrations convergees (tentative $attempt)"');
  });

  it("l'entrypoint de l'image n'a pas changé de comportement attendu par le lanceur", () => {
    expect(entrypoint()).toContain("exec node apps/api/dist/main.js");
  });
});

describe("scripts/release-artefacts.sh : refus avant tout appel à docker", () => {
  const run = (...args: string[]) =>
    spawnSync("bash", ["scripts/release-artefacts.sh", ...args], { cwd: ROOT, encoding: "utf8" });
  const slash = (p: string): string => p.replace(/\\/g, "/");

  it.each(["1.4", "v1.4.0", "", "1.4.0-rc1"])("refuse la version %j (sortie 1)", (version) => {
    const result = run(version, slash(join(tempDir(), "out")));

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^\[release-artefacts\]/m);
  });

  it("refuse l'absence de dossier de sortie (sortie 1)", () => {
    const result = run("9.9.9");

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^\[release-artefacts\]/m);
  });

  it("refuse un composant inconnu (sortie 1)", () => {
    const result = run("9.9.9", slash(join(tempDir(), "out")), "worker");

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^\[release-artefacts\].*worker/m);
  });

  it("refuse un dossier de sortie existant et non vide (sortie 2)", () => {
    const target = tempDir();
    writeFileSync(join(target, "reste.txt"), "x");

    const result = run("9.9.9", slash(target));

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/^\[release-artefacts\]/m);
  });

  it("refuse un dossier de sortie dans le checkout et ne crée rien (sortie 2)", () => {
    // Arrange
    const inside = join(ROOT, "tmp", `refus-artefacts-${process.pid}`, "out");

    // Act
    const result = run("9.9.9", slash(inside));

    // Assert
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/^\[release-artefacts\]/m);
    expect(existsSync(inside)).toBe(false);
    expect(existsSync(dirname(inside))).toBe(false);
  });

  it("accepte un dossier de sortie vide existant jusqu'à la vérification de l'image", () => {
    // Arrange : un préfixe d'image qui n'existe pas localement, pour que le script s'arrête avant toute construction
    const target = tempDir();
    mkdirSync(join(target, "out"));

    // Act
    const result = spawnSync("bash", ["scripts/release-artefacts.sh", "9.9.9", slash(join(target, "out")), "api"], {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, NOLVI_IMAGE_PREFIX: "nolvi-spec-absent/none-" },
    });

    // Assert : refus nommé (image absente ou docker indisponible), jamais une construction
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^\[release-artefacts\]/m);
  });

  it("ne pousse rien, ne se connecte à aucun registre et ne crée aucune release", () => {
    for (const rel of [
      "scripts/release-artefacts.sh",
      "scripts/release-artefacts-smoke.sh",
      "scripts/release-api-artefact.sh",
      "scripts/release-api-start.sh",
    ]) {
      const code = codeLines(rel).join("\n");
      expect(code, rel).not.toMatch(/docker push|docker login|release-push|gh release|docker tag/);
    }
  });
});

describe("facturx : construction, contrôle et smoke réels, sans Docker", () => {
  const slash = (p: string): string => p.replace(/\\/g, "/");
  const bash = (...args: string[]) => spawnSync("bash", args, { cwd: ROOT, encoding: "utf8" });
  const TARBALL = "nolvi-facturx-9.9.9.tar.gz";

  it("écrit exactement le tarball et SHA256SUMS, puis le smoke de structure réussit", () => {
    // Arrange
    const out = slash(join(tempDir(), "out"));

    // Act
    const build = bash("scripts/release-artefacts.sh", "9.9.9", out, "facturx");
    const smoke = bash("scripts/release-artefacts-smoke.sh", "9.9.9", out, "--no-boot", "facturx");

    // Assert
    expect(build.status, build.stderr).toBe(0);
    expect(readdirSync(out).sort()).toEqual(["SHA256SUMS", TARBALL]);
    expect(build.stdout).toContain("Nothing was pushed.");
    expect(smoke.status, smoke.stderr).toBe(0);
    expect(smoke.stdout).toMatch(/^\[release-artefacts-smoke\] SUCCESS/m);
  });

  it("le smoke échoue quand un octet du tarball change", () => {
    // Arrange
    const out = slash(join(tempDir(), "out"));
    expect(bash("scripts/release-artefacts.sh", "9.9.9", out, "facturx").status).toBe(0);
    const bytes = readFileSync(join(out, TARBALL));
    bytes[bytes.length - 1] ^= 0xff;
    writeFileSync(join(out, TARBALL), bytes);

    // Act
    const smoke = bash("scripts/release-artefacts-smoke.sh", "9.9.9", out, "--no-boot", "facturx");

    // Assert
    expect(smoke.status).not.toBe(0);
    expect(smoke.stdout).not.toContain("SUCCESS");
  });
});

describe("scripts/release-dry-run.sh : artefacts", () => {
  const dryRun = (): string => codeLines("scripts/release-dry-run.sh").join("\n");

  it("documente et gère --no-artefacts et --artefacts-dir, sans pousser ni créer de tag", () => {
    const text = dryRun();

    expect(text).toContain("--no-artefacts)");
    expect(text).toContain("--artefacts-dir)");
    expect(text).toContain("bash scripts/release-artefacts.sh");
    expect(text).toContain("bash scripts/release-artefacts-smoke.sh");
    expect(text).toContain("--no-boot");
    expect(text).toContain("Nothing was pushed, no tag was created.");
  });

  it("développe les tableaux sans variable non liée quand ils sont vides (bash 3.2)", () => {
    const bare = dryRun()
      .split("\n")
      .filter((line) => /"\$\{(services|boot_args)\[@\]\}"/.test(line) && !line.includes("[@]+"));

    expect(bare).toEqual([]);
  });

  it("refuse --artefacts-dir dans le dépôt avant de construire quoi que ce soit (sortie 2)", () => {
    // Arrange
    const inside = join(ROOT, "tmp", `refus-dry-run-${process.pid}`, "out").replace(/\\/g, "/");

    // Act
    const result = spawnSync("bash", ["scripts/release-dry-run.sh", "--tag", "v9.9.9", "--artefacts-dir", inside], {
      cwd: ROOT,
      encoding: "utf8",
    });

    // Assert
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/^\[release-dry-run\] --artefacts-dir dans le dépôt/m);
    expect(existsSync(dirname(inside))).toBe(false);
  });
});

describe("scripts/release-api-artefact.sh : deploy de production", () => {
  const script = (): string => codeLines("scripts/release-api-artefact.sh").join("\n");

  it("réessaie le deploy et retire les scripts .bin et le lien vers apps/api, qui figent des chemins de préparation", () => {
    expect(script()).toMatch(/pnpm --filter api deploy --legacy --prod --prefer-offline/);
    expect(script()).toMatch(/^DEPLOY_ATTEMPTS=\d+$/m);
    expect(script()).toContain("-name .bin -prune -exec rm -rf");
    expect(script()).toContain('rm -rf "$stage/node_modules/.pnpm/node_modules/api"');
  });
});

describe("scripts/release-artefacts-smoke.sh : littéraux", () => {
  const smoke = (): string => codeLines("scripts/release-artefacts-smoke.sh").join("\n");

  it("démarre l'image node bookworm-slim de la même version majeure que le stage build de l'api", () => {
    // Arrange
    const dockerfile = read("apps/api/Dockerfile");
    const major = /^FROM node:(\d+)-slim AS build$/m.exec(dockerfile)?.[1];

    // Act
    const literal = /^BOOT_IMAGE="([^"]+)"$/m.exec(smoke())?.[1];

    // Assert
    expect(major).toBeDefined();
    expect(literal).toBe(`node:${major}-bookworm-slim`);
  });

  it("démarre l'image PostgreSQL du compose de release", () => {
    const compose = read("docker-compose.release.yml");
    const composeImage = /^\s+image: (postgres:\S+)$/m.exec(compose)?.[1];

    const literal = /^POSTGRES_IMAGE="([^"]+)"$/m.exec(smoke())?.[1];

    expect(composeImage).toBeDefined();
    expect(literal).toBe(composeImage);
  });

  it("génère son environnement avec scripts/init-env.mjs et n'expose aucun port", () => {
    expect(smoke()).toContain("scripts/init-env.mjs");
    expect(smoke()).not.toMatch(/docker run[^\n]* -p /);
    expect(smoke()).not.toMatch(/--publish/);
  });

  it("installe dans l'image de boot les paquets d'exécution de l'image api", () => {
    const dockerfile = read("apps/api/Dockerfile");
    for (const pkg of ["chromium", "fonts-liberation", "ca-certificates"]) {
      expect(dockerfile, pkg).toContain(pkg);
      expect(smoke(), pkg).toContain(pkg);
    }
  });

  it("masque les secrets générés dans le log de GitHub Actions et attend le serveur TCP de PostgreSQL", () => {
    expect(smoke()).toContain('if [ "${GITHUB_ACTIONS:-}" = "true" ]; then');
    expect(smoke()).toContain("::add-mask::");
    expect(smoke()).toContain("pg_isready -h 127.0.0.1");
    // Disposition de docs/self-hosting.md : extraction en root, API lancée par un utilisateur sans privilège.
    expect(smoke()).toContain("--no-same-owner");
    expect(smoke()).toContain('docker exec -d -u "$RUN_USER"');
    expect(smoke()).toContain('RUN_USER="node"');
  });
});

describe("docs/self-hosting.md : section des artefacts", () => {
  const TITLE = "## Installing without Docker: release artefacts";
  const section = (): string => {
    const guide = read("docs/self-hosting.md");
    const start = guide.indexOf(TITLE);
    expect(start, "section absente").toBeGreaterThan(-1);
    const next = guide.indexOf("\n## ", start + TITLE.length);
    return guide.slice(start, next === -1 ? undefined : next);
  };

  it("est placée entre Uninstall et Known limitations et annoncée dans l'introduction", () => {
    const guide = read("docs/self-hosting.md");

    expect(guide.indexOf("## Uninstall")).toBeLessThan(guide.indexOf(TITLE));
    expect(guide.indexOf(TITLE)).toBeLessThan(guide.indexOf("## Known limitations"));
    expect(guide).toContain("There are three ways to install:");
    expect(guide).toContain("(#installing-without-docker-release-artefacts)");
  });

  it.each(["api", "web", "portal", "facturx"] as const)("télécharge le tarball %s sous le nom exact", (component) => {
    const expected = `releases/download/\${NOLVI_TAG}/${artefactFileName(component, "${NOLVI_VERSION}")}`;

    expect(section()).toContain(expected);
  });

  it("vérifie les sommes avec SHA256SUMS et sha256sum -c", () => {
    expect(section()).toContain("releases/download/${NOLVI_TAG}/SHA256SUMS");
    expect(section()).toContain("sha256sum -c");
  });

  it("nomme les paquets apt de l'image api, présents dans apps/api/Dockerfile", () => {
    const dockerfile = read("apps/api/Dockerfile");
    for (const pkg of ["chromium", "fonts-liberation"]) {
      expect(dockerfile, pkg).toContain(pkg);
      expect(section(), pkg).toContain(`\`${pkg}\``);
    }
  });

  it("nomme les six paquets apt de Factur-X, présents dans services/facturx/Dockerfile", () => {
    const dockerfile = read("services/facturx/Dockerfile");
    for (const pkg of ["libpango-1.0-0", "libpangocairo-1.0-0", "libcairo2", "libgdk-pixbuf-2.0-0", "libffi-dev", "fonts-dejavu"]) {
      expect(dockerfile, pkg).toContain(pkg);
      expect(section(), pkg).toContain(`\`${pkg}\``);
    }
  });

  it("épingle la version d'uv de l'image Factur-X", () => {
    const pinned = /ghcr\.io\/astral-sh\/uv:(\d+\.\d+\.\d+)\s/.exec(read("services/facturx/Dockerfile"))?.[1];

    expect(pinned).toBeDefined();
    expect(section()).toContain(`[uv](https://docs.astral.sh/uv/) ${pinned},`);
  });

  it("annonce la version majeure de Node.js de l'image api", () => {
    const major = /^FROM node:(\d+)-slim AS build$/m.exec(read("apps/api/Dockerfile"))?.[1];

    expect(major).toBeDefined();
    expect(section()).toContain(`Node.js ${major}`);
  });

  it("RELEASING.md décrit les scripts, --artefacts-dir et SHA256SUMS", () => {
    const releasing = read("RELEASING.md");

    for (const needle of ["scripts/release-artefacts.sh", "--artefacts-dir", "--no-artefacts", "SHA256SUMS"]) {
      expect(releasing, needle).toContain(needle);
    }
  });

  // Les artefacts sont sortis en 1.4.0 : la version qui les annonce le fait sous « ### Added ». L'ancienne coupe s'arrêtait
  // au premier « ### Security » du fichier et ne tenait que tant que Unreleased n'en avait pas.
  it("CHANGELOG.md annonce les artefacts dans une section Added", () => {
    const changelog = read("CHANGELOG.md");
    const mention = changelog.indexOf("SHA256SUMS");
    const release = changelog.slice(changelog.lastIndexOf("\n## [", mention), mention);

    expect(mention).toBeGreaterThan(-1);
    expect(release).toContain("### Added");
  });
});
