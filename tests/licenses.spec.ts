import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  EE_PROCESS_UNDECLARED_PACKAGES,
  NOTICE_SECTIONS,
  assertInventoryFloor,
  OVERRIDES,
  classifyEeProcess,
  classifyPython,
  eeProcessFilters,
  effectiveLicense,
  evaluateExpression,
  extractSection,
  isPlatformBinary,
  mergeNotices,
  renderNoticesSection,
  validateOverrides,
} from "../scripts/licenses-lib.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const readNotices = (): string => readFileSync(resolve(ROOT, "THIRD_PARTY_NOTICES"), "utf8").replace(/\r\n/g, "\n");

// Garde des licences (phase 1 v1.4, OSS-07, D-09) : évaluateur d'expressions SPDX, filtre des binaires de plateforme,
// rendu déterministe des mentions tierces. Cas purs : ni pnpm, ni Docker, ni réseau.

describe("evaluateExpression : licences simples (D-09)", () => {
  it.each([
    "MIT",
    "MPL-2.0",
    "LGPL-2.1-or-later",
    "LGPL-3.0-only",
    "Apache-2.0",
    "BSD-3-Clause",
    "CC-BY-4.0",
    "Python-2.0",
    "Unicode-DFS-2016",
    "0BSD",
  ])("autorise %s", (expression) => {
    // Act
    const verdict = evaluateExpression(expression);

    // Assert
    expect(verdict.allowed).toBe(true);
  });

  it.each(["GPL-2.0-only", "GPL-3.0-only", "AGPL-3.0-or-later", "SSPL-1.0", "BUSL-1.1", "CC-BY-NC-4.0", "UNLICENSED"])(
    "refuse %s",
    (expression) => {
      // Act
      const verdict = evaluateExpression(expression);

      // Assert
      expect(verdict.allowed).toBe(false);
      expect(verdict.reason).toContain(expression);
    },
  );

  it.each(["", "   ", "Unknown", "SEE LICENSE IN LICENSE.txt", "Frobnicate-9.0"])(
    "refuse la licence inconnue ou vide %j avec la raison unknown",
    (expression) => {
      // Act
      const verdict = evaluateExpression(expression);

      // Assert
      expect(verdict.allowed).toBe(false);
      expect(verdict.reason).toMatch(/unknown/i);
    },
  );

  it("normalise les graphies courantes non SPDX sans accepter le reste", () => {
    // Act
    const verdicts = ["Apache 2.0", "Apache License 2.0", "BSD", "LGPL-2.1+", "LGPL-2.1"].map((e) =>
      evaluateExpression(e),
    );

    // Assert
    expect(verdicts.map((v) => v.allowed)).toEqual([true, true, true, true, true]);
  });
});

describe("evaluateExpression : expressions composées (T-01-13)", () => {
  it("accepte A OR B si un côté est autorisé", () => {
    // Act
    const verdicts = ["(BSD-3-Clause OR GPL-2.0)", "WTFPL OR MIT", "Apache-2.0 OR MPL-1.1", "(MIT OR CC0-1.0)"].map((e) =>
      evaluateExpression(e),
    );

    // Assert
    expect(verdicts.map((v) => v.allowed)).toEqual([true, true, true, true]);
  });

  it("exige les deux côtés pour A AND B", () => {
    // Act
    const ok = evaluateExpression("(MIT AND Zlib)");
    const okTrois = evaluateExpression("Apache-2.0 AND MIT");
    const refus = evaluateExpression("MIT AND GPL-3.0-only");

    // Assert
    expect(ok.allowed).toBe(true);
    expect(okTrois.allowed).toBe(true);
    expect(refus.allowed).toBe(false);
    expect(refus.reason).toContain("GPL-3.0-only");
  });

  it("respecte la priorité de AND sur OR et les parenthèses", () => {
    // Act
    const andPrioritaire = evaluateExpression("MIT OR GPL-3.0-only AND GPL-2.0-only");
    const parentheses = evaluateExpression("(MIT OR GPL-3.0-only) AND GPL-2.0-only");
    const imbriquee = evaluateExpression("GPL-3.0-only OR (GPL-2.0-only AND (MIT OR ISC))");

    // Assert
    expect(andPrioritaire.allowed).toBe(true);
    expect(parentheses.allowed).toBe(false);
    expect(imbriquee.allowed).toBe(false);
  });

  it("ne confond pas une sous-chaîne avec une licence autorisée", () => {
    // Act
    const verdict = evaluateExpression("MIT-but-GPL-3.0-only");

    // Assert
    expect(verdict.allowed).toBe(false);
  });

  it("cherche une exception WITH en entier et la refuse si elle n'est pas listée", () => {
    // Act
    const classpath = evaluateExpression("GPL-2.0-only WITH Classpath-exception-2.0");
    const listee = evaluateExpression("Apache-2.0 WITH LLVM-exception");
    const orAvecWith = evaluateExpression("MIT OR GPL-2.0-only WITH Classpath-exception-2.0");

    // Assert
    expect(classpath.allowed).toBe(false);
    expect(listee.allowed).toBe(true);
    expect(orAvecWith.allowed).toBe(true);
  });

  it("refuse une expression mal formée", () => {
    // Act
    const verdicts = ["(MIT", "MIT)", "MIT OR", "AND MIT", "MIT AND AND ISC", "()"].map((e) => evaluateExpression(e));

    // Assert
    expect(verdicts.every((v) => !v.allowed)).toBe(true);
  });
});

describe("OVERRIDES (T-01-12)", () => {
  it("rejette à la lecture une surcharge sans raison", () => {
    // Act / Assert
    expect(() => validateOverrides({ foo: { license: "MIT", reason: "", source: "https://example.org" } })).toThrow(
      /reason/,
    );
    expect(() => validateOverrides({ foo: { license: "MIT", reason: "ok" } as never })).toThrow(/source/);
    expect(() => validateOverrides({ foo: { reason: "ok", source: "https://example.org" } as never })).toThrow(
      /license/,
    );
  });

  it("accepte une surcharge complète", () => {
    // Act / Assert
    expect(() =>
      validateOverrides({ foo: { license: "MIT", reason: "métadonnées vides", source: "https://example.org" } }),
    ).not.toThrow();
  });

  it("charge la table livrée sans erreur, chaque entrée documentée", () => {
    // Assert
    for (const [name, entry] of Object.entries(OVERRIDES)) {
      expect(entry.reason, name).toBeTruthy();
      expect(entry.source, name).toMatch(/^https:\/\//);
    }
  });
});

describe("isPlatformBinary", () => {
  it.each([
    "@swc/core-win32-x64-msvc",
    "@esbuild/linux-x64",
    "lightningcss-darwin-arm64",
    "@rollup/rollup-linux-x64-gnu",
    "@rollup/rollup-win32-x64-msvc",
    "@esbuild/win32-x64",
    "fsevents",
  ])("reconnaît %s", (name) => {
    expect(isPlatformBinary(name)).toBe(true);
  });

  it.each(["lightningcss", "linkify-it", "os-tmpdir", "is-linux", "@swc/core", "esbuild", "rollup"])(
    "laisse passer %s",
    (name) => {
      expect(isPlatformBinary(name)).toBe(false);
    },
  );
});

describe("renderNoticesSection", () => {
  const packages = [
    { name: "zod", versions: ["3.0.0"], license: "MIT", homepage: "https://zod.dev" },
    { name: "Acorn", versions: ["8.1.0", "8.2.0"], license: "MIT", homepage: "https://github.com/acornjs/acorn" },
    { name: "banana", versions: ["1.0.0"], license: "ISC" },
  ];

  it("trie par nom sans casse, une ligne par paquet, sans version", () => {
    // Act
    const lines = renderNoticesSection(packages).split("\n");

    // Assert
    expect(lines).toEqual([
      "Acorn | MIT | https://github.com/acornjs/acorn",
      "banana | ISC | -",
      "zod | MIT | https://zod.dev",
    ]);
  });

  it("produit le même texte quel que soit l'ordre d'entrée et la plateforme", () => {
    // Arrange
    const windows = [
      ...packages,
      { name: "@swc/core-win32-x64-msvc", versions: ["1.0.0"], license: "Apache-2.0", homepage: "https://swc.rs" },
      { name: "lightningcss-win32-x64-msvc", versions: ["1.0.0"], license: "MPL-2.0", homepage: "https://x" },
    ];
    const linux = [
      { name: "@esbuild/linux-x64", versions: ["0.1.0"], license: "MIT", homepage: "https://esbuild.github.io" },
      ...[...packages].reverse(),
    ];

    // Act
    const texteWindows = renderNoticesSection(windows);
    const texteLinux = renderNoticesSection(linux);

    // Assert
    expect(texteWindows).toBe(texteLinux);
    expect(texteWindows).not.toMatch(/win32|linux/);
  });

  it("fusionne les versions d'un même paquet en une seule ligne", () => {
    // Act
    const lines = renderNoticesSection([
      { name: "dup", versions: ["1.0.0"], license: "MIT", homepage: "https://a" },
      { name: "dup", versions: ["2.0.0"], license: "MIT", homepage: "https://a" },
    ]).split("\n");

    // Assert
    expect(lines).toEqual(["dup | MIT | https://a"]);
  });
});

describe("classifyPython (D-09)", () => {
  const dist = (fields: object) => ({ name: "x", license_expression: "", license: "", classifiers: [], ...fields });

  it("préfère le champ License-Expression (PEP 639)", () => {
    // Act
    const licence = classifyPython(
      dist({ license_expression: "MIT", classifiers: ["License :: OSI Approved :: Apache Software License"] }),
    );

    // Assert
    expect(licence).toBe("MIT");
  });

  it.each([
    ["License :: OSI Approved :: MIT License", "MIT"],
    ["License :: OSI Approved :: Mozilla Public License 2.0 (MPL 2.0)", "MPL-2.0"],
    ["License :: OSI Approved :: Apache Software License", "Apache-2.0"],
  ])("traduit le classifier %s en %s", (classifier, expected) => {
    // Act
    const licence = classifyPython(dist({ classifiers: [classifier] }));

    // Assert
    expect(licence).toBe(expected);
  });

  it("donne un verdict autorisé pour le classifier BSD", () => {
    // Act
    const licence = classifyPython(dist({ classifiers: ["License :: OSI Approved :: BSD License"] }));

    // Assert
    expect(evaluateExpression(licence).allowed).toBe(true);
  });

  it("combine plusieurs classifiers avec OR (pyphen) et autorise le résultat", () => {
    // Arrange
    const pyphen = dist({
      classifiers: [
        "License :: OSI Approved :: GNU General Public License v2 or later (GPLv2+)",
        "License :: OSI Approved :: GNU Lesser General Public License v2 or later (LGPLv2+)",
        "License :: OSI Approved :: Mozilla Public License 1.1 (MPL 1.1)",
      ],
    });

    // Act
    const licence = classifyPython(pyphen);

    // Assert
    expect(licence).toContain(" OR ");
    expect(evaluateExpression(licence).allowed).toBe(true);
  });

  it("refuse un paquet dont le seul classifier est GPL", () => {
    // Act
    const licence = classifyPython(
      dist({ classifiers: ["License :: OSI Approved :: GNU General Public License v3 (GPLv3)"] }),
    );

    // Assert
    expect(evaluateExpression(licence).allowed).toBe(false);
  });

  it("retombe sur le champ License quand il n'y a ni expression ni classifier", () => {
    // Act
    const licence = classifyPython(dist({ license: "BSD-3-Clause" }));

    // Assert
    expect(licence).toBe("BSD-3-Clause");
  });

  it("ignore un champ License qui est un texte de copyright quand un classifier existe", () => {
    // Act
    const licence = classifyPython(
      dist({ license: "Copyright (c) 2016, Someone", classifiers: ["License :: OSI Approved :: BSD License"] }),
    );

    // Assert
    expect(evaluateExpression(licence).allowed).toBe(true);
  });

  it("refuse un classifier inconnu même à côté d'un classifier permissif (LW-09)", () => {
    // Act
    const mixed = classifyPython(
      dist({ classifiers: ["License :: OSI Approved :: MIT License", "License :: Other/Proprietary License"] }),
    );
    const twoUnknown = classifyPython(
      dist({ classifiers: ["License :: Other/Proprietary License", "License :: Free For Home Use"] }),
    );

    // Assert
    expect(mixed).toBe("(MIT) AND Unknown");
    expect(evaluateExpression(mixed).allowed).toBe(false);
    expect(twoUnknown).toBe("Unknown");
    expect(evaluateExpression(twoUnknown).allowed).toBe(false);
  });

  it("traite un classifier inconnu comme inconnu, donc refusé", () => {
    // Act
    const licence = classifyPython(dist({ classifiers: ["License :: Other/Proprietary License"] }));

    // Assert
    expect(evaluateExpression(licence).allowed).toBe(false);
    expect(evaluateExpression(licence).reason).toMatch(/unknown/i);
  });

  it("refuse une distribution sans aucune information de licence", () => {
    // Act
    const licence = classifyPython(dist({ name: "mystere" }));

    // Assert
    expect(evaluateExpression(licence).allowed).toBe(false);
  });

  it("applique la surcharge saxonche (MPL-2.0, raison et source) avant l'évaluation", () => {
    // Arrange
    const entry = OVERRIDES["saxonche"];

    // Act
    const licence = classifyPython(dist({ name: "saxonche" }));

    // Assert
    expect(entry.license).toBe("MPL-2.0");
    expect(entry.reason.length).toBeGreaterThan(10);
    expect(entry.source).toMatch(/^https:\/\/www\.saxonica\.com\//);
    expect(licence).toBe("MPL-2.0");
    expect(effectiveLicense("saxonche", "")).toBe("MPL-2.0");
  });

  it("accepte iso4217 (domaine public) par sa surcharge nommée, pas par son classifier", () => {
    // Act
    const parClassifier = classifyPython(dist({ name: "autre-paquet", classifiers: ["License :: Public Domain"] }));
    const parSurcharge = classifyPython(dist({ name: "iso4217", classifiers: ["License :: Public Domain"] }));

    // Assert
    expect(evaluateExpression(parClassifier).allowed).toBe(false);
    expect(parSurcharge).toBe("LicenseRef-Public-Domain");
    expect(evaluateExpression(parSurcharge).allowed).toBe(true);
    expect(OVERRIDES["iso4217"].source).toMatch(/^https:\/\/github\.com\/dahlia\/iso4217\//);
  });
});

describe("renderNoticesSection pour Python", () => {
  it("garde le format et le tri du bloc npm", () => {
    // Act
    const lines = renderNoticesSection([
      { name: "weasyprint", license: "BSD", homepage: "https://doc.courtbouillon.org/weasyprint/" },
      { name: "Jinja2", license: "BSD", homepage: "" },
      { name: "certifi", license: "MPL-2.0", homepage: "https://github.com/certifi/python-certifi" },
    ]).split("\n");

    // Assert
    expect(lines).toEqual([
      "certifi | MPL-2.0 | https://github.com/certifi/python-certifi",
      "Jinja2 | BSD | -",
      "weasyprint | BSD | https://doc.courtbouillon.org/weasyprint/",
    ]);
  });
});

describe("mergeNotices : la section écrite à la main survit à la régénération (D-09)", () => {
  const manuel =
    "System components in the images\n===============================\n\nCaddy | x | Apache-2.0 | https://example.org\n";
  const texte = [
    "En-tête écrit à la main",
    "",
    NOTICE_SECTIONS.npm.begin,
    "ancien | MIT | -",
    NOTICE_SECTIONS.npm.end,
    "",
    NOTICE_SECTIONS.python.begin,
    "vieux | MIT | -",
    NOTICE_SECTIONS.python.end,
    "",
    manuel,
  ].join("\n");

  it("ne change que les blocs générés, le reste octet pour octet", () => {
    // Act
    const fusionne = mergeNotices(texte, { npm: "neuf | MIT | -", python: "frais | BSD | -" });

    // Assert
    expect(extractSection(fusionne, "npm")).toBe("neuf | MIT | -");
    expect(extractSection(fusionne, "python")).toBe("frais | BSD | -");
    expect(fusionne.startsWith("En-tête écrit à la main\n\n")).toBe(true);
    expect(fusionne.endsWith(manuel)).toBe(true);
  });

  it("est idempotent", () => {
    // Arrange
    const sections = { npm: "neuf | MIT | -", python: "frais | BSD | -" };

    // Act
    const une = mergeNotices(texte, sections);
    const deux = mergeNotices(une, sections);

    // Assert
    expect(deux).toBe(une);
  });

  it("ne touche pas au bloc absent de la fusion", () => {
    // Act
    const fusionne = mergeNotices(texte, { npm: "neuf | MIT | -" });

    // Assert
    expect(extractSection(fusionne, "python")).toBe("vieux | MIT | -");
  });

  it("accepte un fichier en fins de ligne CRLF", () => {
    // Act
    const fusionne = mergeNotices(texte.replace(/\n/g, "\r\n"), { npm: "neuf | MIT | -" });

    // Assert
    expect(extractSection(fusionne, "npm")).toBe("neuf | MIT | -");
    expect(fusionne).not.toContain("\r");
  });

  it("ajoute à la fin un bloc dont les marqueurs manquent", () => {
    // Act
    const fusionne = mergeNotices("Début\n", { python: "frais | BSD | -" });

    // Assert
    expect(extractSection(fusionne, "python")).toBe("frais | BSD | -");
    expect(fusionne.startsWith("Début\n")).toBe(true);
  });
});

describe("THIRD_PARTY_NOTICES livré (D-09)", () => {
  const notices = readNotices();
  const system = notices.slice(notices.indexOf("System components in the images\n"));

  it("a les blocs npm et Python générés, sans binaire de plateforme", () => {
    // Act
    const blocs = [extractSection(notices, "npm"), extractSection(notices, "python")];

    // Assert
    for (const bloc of blocs) {
      expect(bloc).toBeTruthy();
      expect(bloc).not.toMatch(/-(win32|linux|darwin)-/);
    }
    expect(extractSection(notices, "python")).toMatch(/^saxonche \| MPL-2\.0 \|/m);
  });

  it("place la section des composants système après les blocs générés", () => {
    // Assert
    expect(notices.indexOf("System components in the images\n")).toBeGreaterThan(
      notices.indexOf(NOTICE_SECTIONS.python.end),
    );
  });

  it.each([
    "Debian",
    "Chromium",
    "Ghostscript",
    "Eclipse Temurin",
    "veraPDF",
    "pango",
    "cairo",
    "gdk-pixbuf",
    "nginx",
    "Caddy",
    "PostgreSQL",
    "MinIO",
  ])("nomme %s avec une licence et une source", (composant) => {
    // Arrange
    const ligne = system.split("\n").find((l) => l.startsWith(composant));

    // Act
    const champs = (ligne ?? "").split(" | ");

    // Assert
    expect(ligne, composant).toBeDefined();
    expect(champs.length, composant).toBeGreaterThanOrEqual(4);
    expect(champs.at(-1), composant).toMatch(/https:\/\/|\/usr\/share\/doc\/|\/opt\/verapdf\//);
  });

  it("ne cite ni .planning ni private/", () => {
    // Assert
    expect(notices).not.toContain(".planning");
    expect(notices).not.toMatch(/(^|[\s/])private\//m);
  });
});


describe("assertInventoryFloor (MD-02)", () => {
  it("refuse un inventaire vide ou anormalement petit au lieu de passer au vert", () => {
    // Act
    const empty = () => assertInventoryFloor([], 500, "npm");
    const truncated = () => assertInventoryFloor(new Array(12).fill({ name: "x" }), 500, "npm");

    // Assert
    expect(empty).toThrow(/anormalement petit : 0 paquets/);
    expect(truncated).toThrow(/12 paquets, au moins 500/);
  });

  it("rend l'inventaire inchangé quand il atteint le plancher", () => {
    // Arrange
    const packages = new Array(500).fill({ name: "x" });

    // Act
    const checked = assertInventoryFloor(packages, 500, "npm");

    // Assert
    expect(checked).toBe(packages);
  });

  it("licenses-audit.mjs applique le plancher à toute lecture npm (check-npm, write, check-ee-process), aucune n'y échappe", () => {
    // Arrange
    const source = readFileSync(resolve(ROOT, "scripts/licenses-audit.mjs"), "utf8");

    // Act
    const reads = source.match(/readNpmInventory\(/g) ?? [];
    const floored = source.match(/assertInventoryFloor\(readNpmInventory\(/g) ?? [];

    // Assert : la définition plus trois appels gardés, rien d'autre.
    expect(reads).toHaveLength(4);
    expect(floored).toHaveLength(3);
  });

  it("la lecture de check-ee-process est plafonnée et passe par eeProcessFilters(), avant « licenses »", () => {
    // Arrange
    const source = readFileSync(resolve(ROOT, "scripts/licenses-audit.mjs"), "utf8");

    // Act
    const call = source.match(/assertInventoryFloor\(readNpmInventory\(\["--prod"\], eeProcessFilters\(\)\)/g) ?? [];
    const spawned = source.match(/\[\.\.\.leadingArgs, "licenses", "list"/g) ?? [];

    // Assert
    expect(call).toHaveLength(1);
    expect(spawned).toHaveLength(1);
  });
});

describe("classifyEeProcess (EE-05)", () => {
  const pkg = (name: string, license: string) => ({ name, versions: ["1.0.0"], license });

  it("laisse passer une dépendance permissive sans rien classer", () => {
    // Act
    const result = classifyEeProcess([pkg("a", "MIT")]);

    // Assert
    expect(result).toEqual({ blocked: [], weakCopyleft: [], choices: [] });
  });

  it.each(["GPL-3.0-only", "AGPL-3.0-or-later", "GPL-2.0-only AND MIT"])("bloque %s avec sa raison", (license) => {
    // Act
    const { blocked } = classifyEeProcess([pkg("fort", license)]);

    // Assert
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({ name: "fort", license });
    expect(blocked[0].reason).toMatch(/denied/);
  });

  it.each(["", "UNKNOWN"])("bloque la licence inconnue %j", (license) => {
    // Act
    const { blocked } = classifyEeProcess([pkg("inconnu", license)]);

    // Assert
    expect(blocked).toHaveLength(1);
    expect(blocked[0].reason).toMatch(/unknown licence/);
  });

  it.each(["(BSD-3-Clause OR GPL-2.0)", "GPL-3.0-or-later OR MPL-2.0"])("range %s parmi les choix, sans bloquer", (license) => {
    // Act
    const result = classifyEeProcess([pkg("choix", license)]);

    // Assert
    expect(result.blocked).toEqual([]);
    expect(result.choices).toEqual([{ name: "choix", license }]);
    expect(result.weakCopyleft).toEqual([]);
  });

  it.each(["MPL-2.0", "LGPL-3.0-or-later"])("range %s parmi les copylefts faibles", (license) => {
    // Act
    const result = classifyEeProcess([pkg("faible", license)]);

    // Assert
    expect(result.blocked).toEqual([]);
    expect(result.weakCopyleft).toEqual([{ name: "faible", license }]);
  });

  it.each(["EPL-2.0", "CDDL-1.0"])("bloque %s tant que la politique ne l'autorise pas, sans le ranger en copyleft faible", (license) => {
    // Act
    const result = classifyEeProcess([pkg("hors-politique", license)]);

    // Assert
    expect(result.blocked).toHaveLength(1);
    expect(result.weakCopyleft).toEqual([]);
  });

  it("laisse un binaire de plateforme MPL-2.0 hors des copylefts faibles", () => {
    // Act
    const result = classifyEeProcess([pkg("lightningcss-linux-x64-gnu", "MPL-2.0"), pkg("lightningcss", "MPL-2.0")]);

    // Assert
    expect(result.weakCopyleft.map((entry: { name: string }) => entry.name)).toEqual(["lightningcss"]);
  });

  it("évalue quand même un binaire de plateforme pour le blocage", () => {
    // Act
    const { blocked } = classifyEeProcess([pkg("foo-linux-x64-gnu", "GPL-3.0-only")]);

    // Assert
    expect(blocked.map((entry: { name: string }) => entry.name)).toEqual(["foo-linux-x64-gnu"]);
  });

  it("applique la surcharge passée avant l'évaluation", () => {
    // Arrange
    const overrides = { "node-forge": { license: "GPL-2.0-only", reason: "test", source: "test" } };

    // Act
    const { blocked, choices } = classifyEeProcess([pkg("node-forge", "(BSD-3-Clause OR GPL-2.0)")], overrides);

    // Assert
    expect(choices).toEqual([]);
    expect(blocked.map((entry: { name: string }) => entry.name)).toEqual(["node-forge"]);
  });

  it("ne modifie pas l'entrée et trie chaque liste par nom", () => {
    // Arrange
    const input = [pkg("zeta", "MPL-2.0"), pkg("alpha", "MPL-2.0"), pkg("mid", "MIT")];
    const snapshot = JSON.parse(JSON.stringify(input));

    // Act
    const { weakCopyleft } = classifyEeProcess(input);

    // Assert
    expect(input).toEqual(snapshot);
    expect(weakCopyleft.map((entry: { name: string }) => entry.name)).toEqual(["alpha", "zeta"]);
  });
});

// Paquets du workspace importés par apps/api/src sans figurer dans apps/api/package.json : hors de « pnpm --filter api ».
function undeclaredWorkspaceImports(): { names: string[]; scanned: number } {
  const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
  const paths: Record<string, string[]> = readJson(resolve(ROOT, "tsconfig.base.json")).compilerOptions.paths;
  const declared = readJson(resolve(ROOT, "apps/api/package.json")).dependencies ?? {};
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".spec.ts")) files.push(full);
    }
  };
  walk(resolve(ROOT, "apps/api/src"));
  const imported = new Set<string>();
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/(?:from\s+|import\()\s*["'](@nolvi\/[a-z-]+)["']/g)) imported.add(match[1]);
  }
  const names = [...imported].filter((name) => {
    const entry = paths[name]?.[0];
    if (!entry || declared[name]) return false;
    // Le dossier du paquet est le parent de src/ : sans package.json, il n'a aucune dépendance propre à auditer.
    const folder = resolve(ROOT, entry.split("/src/")[0]);
    return existsSync(resolve(folder, "package.json"));
  });
  return { names: names.sort(), scanned: files.length };
}

describe("fermeture auditée du processus api (EE-05, T-02.3-37)", () => {
  it("eeProcessFilters() commence par api puis ajoute un --filter par import non déclaré", () => {
    // Act
    const filters = eeProcessFilters();

    // Assert
    expect(filters).toEqual(["--filter", "api", "--filter", "@nolvi/invoicing"]);
  });

  it("EE_PROCESS_UNDECLARED_PACKAGES suit les imports réels de apps/api/src", () => {
    // Act
    const { names, scanned } = undeclaredWorkspaceImports();

    // Assert
    expect(scanned).toBeGreaterThanOrEqual(50);
    expect([...EE_PROCESS_UNDECLARED_PACKAGES].sort()).toEqual(names);
  });
});
