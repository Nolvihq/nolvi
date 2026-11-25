import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ROOT,
  fileExists,
  isInScope,
  isLocaleJson,
  isSpec,
  listFiles,
  namespaceFiles,
  namespaceSelection,
  readText,
  scopePrefixes,
} from "./support/i18n-scan";

// Garde « pas de tiret long dans les textes visibles » (décision du mainteneur) : aucun tiret cadratin (U+2014) ni
// demi-cadratin (U+2013) dans le texte affiché par apps/web et apps/portal (code, locales JSON, titres HTML).
// Seul le placeholder de cellule vide (un littéral ou un nœud JSX réduit au tiret) est autorisé.
// Limite connue : l'analyse est ligne à ligne. Un « // » dans une chaîne, hors URL (« :// »), tronque la ligne
// et peut masquer un tiret situé après lui.
// Les catalogues JSON web, portail et API (FR et EN) sont balayés ; chemins normalisés en « / » pour Windows.
// Périmètre ciblé : I18N_SCOPE (préfixes) ou I18N_NAMESPACES (paires <racine>/<namespace>) restreint le balayage aux
// fichiers d'un plan de zone ; les assertions de comptage ne tournent que sans filtre.
// Lecture du système de fichiers seulement : aucune base, aucun réseau.

const EM = "\u2014";
const EN = "\u2013";
const DASH = /[\u2014\u2013]/;

// Liste blanche documentée : placeholder de cellule vide, seul usage visible autorisé d'un tiret long.
const PLACEHOLDERS: readonly RegExp[] = [
  /(["'`])[\u2014\u2013]\1/g, // littéral réduit au tiret : "—", '–', `—`
  />\s*[\u2014\u2013]\s*</g, // nœud texte JSX réduit au tiret : <span>—</span>
];

// Renvoie les numéros de ligne (base 1) qui portent un tiret long dans du texte visible, hors commentaires et
// hors placeholders.
export function findVisibleDashes(source: string): number[] {
  const hits: number[] = [];
  let inBlock = false;
  source.split(/\r?\n/).forEach((raw, index) => {
    let line = raw;
    if (inBlock) {
      const end = line.indexOf("*/");
      if (end === -1) return;
      line = line.slice(end + 2);
      inBlock = false;
    }
    // Ligne de continuation d'un bloc JSDoc isolée (« * texte ») : traitée comme un commentaire.
    if (/^\s*\*(\s|$)/.test(line)) return;
    // Commentaires fermés sur la ligne (couvre aussi {/* ... */} en JSX) et commentaires HTML.
    line = line.replace(/\/\*.*?\*\//g, "").replace(/<!--.*?-->/g, "");
    // Commentaire de ligne AVANT tout opener de bloc : « // locales/*.json » ne doit pas ouvrir un faux bloc.
    // « : » devant « // » protège les URL (https://...).
    line = line.replace(/(^|[^:])\/\/.*$/, "$1");
    // Opener de bloc restant : seulement en début de ligne ou après un espace ou « { » (pas « image/* »).
    const opener = /(^|[\s{])\/\*/.exec(line);
    if (opener) {
      line = line.slice(0, opener.index + opener[1].length);
      inBlock = true;
    }
    for (const placeholder of PLACEHOLDERS) line = line.replace(placeholder, "");
    if (DASH.test(line)) hits.push(index + 1);
  });
  return hits;
}

// --- Cas unitaires du détecteur --------------------------------------------------------------------------------

describe("findVisibleDashes : détecte les tirets longs visibles", () => {
  it("signale l'ancienne phrase de la bannière IA", () => {
    const source = `      <span>Brouillon généré par IA ${EM} relisez et ajustez avant d'envoyer.</span>`;
    expect(findVisibleDashes(source)).toEqual([1]);
  });

  it("signale un séparateur code/libellé JSX", () => {
    expect(findVisibleDashes(`  {c.code} ${EM} {c.label}`)).toEqual([1]);
  });

  it("signale un gabarit avec un tiret entre deux interpolations", () => {
    expect(findVisibleDashes("const label = `${a} " + EN + " ${b}`;")).toEqual([1]);
  });

  it("signale une valeur de locale JSON", () => {
    expect(findVisibleDashes(`    "mention": "Reverse charge ${EM} VAT due by recipient"`)).toEqual([1]);
  });

  it("garde les URL intactes", () => {
    expect(findVisibleDashes(`const url = "https://example.com/a"; const t = "x ${EM} y";`)).toEqual([1]);
    expect(findVisibleDashes(`const url = "https://example.com/a-b";`)).toEqual([]);
  });

  it("ne confond pas un commentaire « // /api/* » avec un bloc", () => {
    const source = [`// proxy /api/* vers l'API`, `<p>Texte ${EM} visible</p>`].join("\n");
    expect(findVisibleDashes(source)).toEqual([2]);
  });

  it("ne confond pas accept=\"image/*\" avec un bloc", () => {
    const source = [`<input accept="image/*" />`, `<p>Texte ${EM} visible</p>`].join("\n");
    expect(findVisibleDashes(source)).toEqual([2]);
  });
});

describe("findVisibleDashes : ignore commentaires et placeholders", () => {
  it.each([
    ["commentaire de ligne", `// Wave 0 ${EM} RED stubs`],
    ["ligne de bloc avec étoile", ` * Enregistré ${EM} réessai`],
    ["commentaire JSX", `{/* section ${EM} entête */}`],
    ["commentaire de ligne après du code", `staleTime: 5 * 60 * 1000, // 5 min ${EM} évite les re-fetch`],
    ["return du seul tiret", `  return "${EM}";`],
    ["valeur par défaut du seul tiret", `{reason ?? "${EN}"}`],
    ["nœud JSX réduit au tiret", `<span className="x">${EM}</span>`],
  ])("renvoie [] pour : %s", (_label, source) => {
    expect(findVisibleDashes(source)).toEqual([]);
  });

  it("ignore le milieu d'un bloc multiligne sans étoile en tête", () => {
    const source = ["/*", `  texte ${EM} sans étoile`, "*/", "const a = 1;"].join("\n");
    expect(findVisibleDashes(source)).toEqual([]);
  });

  it("reprend l'analyse après la fin d'un bloc multiligne", () => {
    const source = ["/*", `  texte ${EM} commenté`, "*/", `<p>Visible ${EM} ici</p>`].join("\n");
    expect(findVisibleDashes(source)).toEqual([4]);
  });
});

// --- Balayage réel ----------------------------------------------------------------------------------------------

const isCatalogueJson = (path: string): boolean => path.endsWith(".json");

// Fichiers dont le contenu s'affiche à l'écran : sources web et portail (hors specs), locales JSON, titres HTML.
// Chemins relatifs au dépôt, séparateurs « / ».
function visibleTextFiles(): string[] {
  const sources = ["apps/web/src", "apps/portal/src"].flatMap((dir) =>
    listFiles(dir, (path) => (/\.tsx?$/.test(path) && !isSpec(path)) || isLocaleJson(path)),
  );
  // Catalogues de l'API (messages de validation et d'erreur renvoyés aux utilisateurs).
  const apiCatalogues = listFiles("apps/api/src/i18n", isCatalogueJson);
  const pages = ["apps/web/index.html", "apps/portal/index.html"];
  // Textes imprimés ou envoyés hors du web : mentions TVA des factures, gabarits PDF, mails et gabarits légaux.
  const printed = [
    "packages/shared/src/vat.ts",
    "packages/proposals/src/pdf-template.ts",
    "packages/invoicing/src/invoice-template.ts",
    ...listFiles("apps/api/src/mail/templates", (path) => /\.ts$/.test(path) && !isSpec(path)),
    ...listFiles("apps/api/src/legal/templates", (path) => /\.ts$/.test(path) && !isSpec(path)),
  ];
  return [...sources, ...apiCatalogues, ...pages, ...printed].filter((file) => fileExists(file));
}

const prefixes = scopePrefixes();
const selection = namespaceSelection();
const scoped = prefixes !== null || selection !== null;

// Sans filtre : tous les fichiers. Avec filtre : ceux sous un préfixe I18N_SCOPE ou d'une paire I18N_NAMESPACES.
function scannedFiles(): string[] {
  const all = visibleTextFiles();
  if (!scoped) return all;
  const namespaced = new Set(selection ? namespaceFiles(selection) : []);
  return all.filter((file) => (prefixes !== null && isInScope(file, prefixes)) || namespaced.has(file));
}

// Comptage indépendant des catalogues JSON sur le disque (sans passer par listFiles ni par le matcher testé).
function countCatalogueJson(): number {
  return ["apps/web/src/locales", "apps/portal/src/locales", "apps/api/src/i18n"]
    .map((dir) => join(ROOT, dir))
    .filter((dir) => existsSync(dir))
    .reduce((total, dir) => total + (readdirSync(dir, { recursive: true }) as string[]).filter((name) => name.endsWith(".json")).length, 0);
}

describe("textes visibles web, portail, factures et mails", () => {
  it("ne contiennent aucun tiret long (hors placeholder de cellule vide)", () => {
    const violations = scannedFiles().flatMap((file) =>
      findVisibleDashes(readText(file)).map((line) => `${file}:${line}`),
    );
    expect(violations).toEqual([]);
  });

  it.skipIf(scoped)("balaie bien des fichiers (le test ne passe pas à vide)", () => {
    expect(visibleTextFiles().length).toBeGreaterThan(50);
  });

  it.skipIf(scoped)("locale JSON scanned : tous les catalogues du disque sont balayés (Windows compris)", () => {
    const scanned = visibleTextFiles().filter(isCatalogueJson).length;
    expect(scanned).toBe(countCatalogueJson());
    expect(scanned).toBeGreaterThanOrEqual(70);
  });
});
