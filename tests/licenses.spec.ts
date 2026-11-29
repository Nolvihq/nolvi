import { describe, expect, it } from "vitest";
import {
  OVERRIDES,
  classifyPython,
  effectiveLicense,
  evaluateExpression,
  isPlatformBinary,
  renderNoticesSection,
  validateOverrides,
} from "../scripts/licenses-lib.mjs";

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
