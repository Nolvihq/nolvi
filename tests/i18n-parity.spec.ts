import { describe, expect, it } from "vitest";
import {
  CATALOGUE_LANGS,
  CATALOGUE_ROOTS,
  type CatalogueLang,
  type CatalogueRoot,
  cataloguePath,
  catalogueNamespaces,
  fileExists,
  flattenKeys,
  ignoredKeys,
  namespaceSelection,
  placeholders,
  readJson,
  readText,
  valueAt,
} from "./support/i18n-scan";

// Garde de parité FR/EN (I18N-01, D-22) pour les catalogues web, portail et API : mêmes fichiers, mêmes clés, mêmes
// marqueurs d'interpolation, aucune valeur vide, aucun accent français dans une valeur EN (sauf `_i18n_ignore`).
// Périmètre ciblé : I18N_NAMESPACES=web/auth,api/domain limite le contrôle à ces paires (les plans de zone en
// parallèle ne se rendent pas rouges entre eux) ; les contrôles de registre et de plancher ne tournent que sans filtre.
// Lecture du système de fichiers seulement : aucune base, aucun réseau.

const FRENCH_ACCENT = /[àâäçéèêëîïôöùûüÿœ]/i;

// Plancher par catalogue : le test ne passe pas à vide si les fichiers disparaissent.
const FLOORS: Readonly<Record<CatalogueRoot, number>> = { web: 33, portal: 2, api: 1 };

// Fichiers `resources.ts` à comparer au disque (l'API charge ses catalogues par dossier, sans registre).
const REGISTRIES: Readonly<Partial<Record<CatalogueRoot, string>>> = {
  web: "apps/web/src/shared/i18n/resources.ts",
  portal: "apps/portal/src/shared/i18n/resources.ts",
};

// --- Cas unitaires ----------------------------------------------------------------------------------------------

describe("flattenKeys", () => {
  it("renvoie les chemins pointés des feuilles texte", () => {
    expect(flattenKeys({ a: { b: "x", c: "y" }, d: "z" })).toEqual(["a.b", "a.c", "d"]);
  });

  it("ignore _i18n_ignore à la racine seulement", () => {
    expect(flattenKeys({ a: "x", _i18n_ignore: ["a"] })).toEqual(["a"]);
    expect(flattenKeys({ a: { _i18n_ignore: "x" } })).toEqual(["a._i18n_ignore"]);
  });

  it("indexe les tableaux de textes et saute les valeurs non texte", () => {
    expect(flattenKeys({ list: ["un", "deux"], n: 3, ok: true, vide: null })).toEqual(["list.0", "list.1"]);
  });
});

describe("placeholders", () => {
  it("lit les deux formes d'interpolation, triées", () => {
    expect(placeholders("Bonjour {{name}}, {count} lignes")).toEqual(["{count}", "{{name}}"]);
  });

  it("ramène les formats et l'échappement au nom", () => {
    expect(placeholders("{{ total, number }} et {{- raw}}")).toEqual(["{{raw}}", "{{total}}"]);
  });

  it("garde les chemins pointés et dédoublonne", () => {
    expect(placeholders("{{constraints.0}} {{constraints.0}}")).toEqual(["{{constraints.0}}"]);
  });

  it("renvoie [] sans marqueur", () => {
    expect(placeholders("Aucun marqueur")).toEqual([]);
  });
});

// --- Balayage réel ----------------------------------------------------------------------------------------------

const selection = namespaceSelection();
const scoped = selection !== null;

// Namespaces contrôlés pour une racine : ceux de la sélection, sinon l'union des fichiers fr et en du disque.
function namespacesToCheck(root: CatalogueRoot): string[] {
  if (selection) return selection.filter((pair) => pair.root === root).map((pair) => pair.namespace);
  return [...new Set([...catalogueNamespaces(root, "fr"), ...catalogueNamespaces(root, "en")])].sort();
}

// Catalogue d'une paire : undefined si le fichier manque (signalé par le contrôle « mêmes fichiers »).
function load(root: CatalogueRoot, lang: CatalogueLang, namespace: string): unknown {
  const path = cataloguePath(root, lang, namespace);
  return fileExists(path) ? readJson(path) : undefined;
}

interface Pair {
  readonly namespace: string;
  readonly fr: unknown;
  readonly en: unknown;
}

const pairsOf = (root: CatalogueRoot): Pair[] =>
  namespacesToCheck(root)
    .map((namespace) => ({ namespace, fr: load(root, "fr", namespace), en: load(root, "en", namespace) }))
    .filter((pair) => pair.fr !== undefined && pair.en !== undefined);

const roots = Object.keys(CATALOGUE_ROOTS) as CatalogueRoot[];

describe.each(roots)("parité FR/EN : catalogue %s", (root) => {
  it("fr et en contiennent les mêmes fichiers", () => {
    const missing = namespacesToCheck(root).flatMap((namespace) =>
      CATALOGUE_LANGS.filter((lang) => !fileExists(cataloguePath(root, lang, namespace))).map(
        (lang) => `${cataloguePath(root, lang, namespace)} : fichier manquant`,
      ),
    );
    expect(missing).toEqual([]);
  });

  it("chaque paire porte exactement les mêmes clés", () => {
    const diffs = pairsOf(root).flatMap(({ namespace, fr, en }) => {
      const frKeys = new Set(flattenKeys(fr));
      const enKeys = new Set(flattenKeys(en));
      return [
        ...[...frKeys].filter((key) => !enKeys.has(key)).map((key) => `${cataloguePath(root, "en", namespace)}:${key} : absente en EN`),
        ...[...enKeys].filter((key) => !frKeys.has(key)).map((key) => `${cataloguePath(root, "fr", namespace)}:${key} : absente en FR`),
      ];
    });
    expect(diffs).toEqual([]);
  });

  it("chaque clé garde le même jeu de marqueurs d'interpolation (hors _i18n_ignore)", () => {
    // Une clé listée dans _i18n_ignore de l'EN est volontairement différente : par exemple le texte français persisté
    // par l'API (`{{raw}}`) que la version anglaise remplace par une phrase générique sans le montrer.
    const diffs = pairsOf(root).flatMap(({ namespace, fr, en }) =>
      flattenKeys(fr).flatMap((key) => {
        if (ignoredKeys(en).includes(key)) return [];
        const frValue = valueAt(fr, key);
        const enValue = valueAt(en, key);
        if (typeof frValue !== "string" || typeof enValue !== "string") return [];
        const frMarks = placeholders(frValue);
        const enMarks = placeholders(enValue);
        return frMarks.join("|") === enMarks.join("|")
          ? []
          : [`${cataloguePath(root, "en", namespace)}:${key} : marqueurs FR [${frMarks.join(", ")}] et EN [${enMarks.join(", ")}] différents`];
      }),
    );
    expect(diffs).toEqual([]);
  });

  it("aucune valeur n'est vide", () => {
    const empties = pairsOf(root).flatMap(({ namespace, fr, en }) =>
      CATALOGUE_LANGS.flatMap((lang) => {
        const json = lang === "fr" ? fr : en;
        return flattenKeys(json)
          .filter((key) => String(valueAt(json, key)).trim() === "")
          .map((key) => `${cataloguePath(root, lang, namespace)}:${key} : valeur vide`);
      }),
    );
    expect(empties).toEqual([]);
  });

  it("aucune valeur EN ne contient d'accent français (hors _i18n_ignore)", () => {
    const accented = pairsOf(root).flatMap(({ namespace, en }) => {
      const allowed = new Set(ignoredKeys(en));
      return flattenKeys(en)
        .filter((key) => !allowed.has(key) && FRENCH_ACCENT.test(String(valueAt(en, key))))
        .map((key) => `${cataloguePath(root, "en", namespace)}:${key} : lettre accentuée française en EN`);
    });
    expect(accented).toEqual([]);
  });

  it.skipIf(scoped)("le catalogue ne passe pas à vide (plancher de namespaces)", () => {
    expect(catalogueNamespaces(root, "fr").length).toBeGreaterThanOrEqual(FLOORS[root]);
    expect(catalogueNamespaces(root, "en").length).toBeGreaterThanOrEqual(FLOORS[root]);
  });
});

describe.each(Object.entries(REGISTRIES) as [CatalogueRoot, string][])("registre resources.ts : %s", (root, registry) => {
  it.skipIf(scoped)("importe exactement les fichiers présents sur disque", () => {
    const source = readText(registry);
    const mismatches = CATALOGUE_LANGS.flatMap((lang) => {
      const registered = [...source.matchAll(/from\s+["'][^"']*\/locales\/(fr|en)\/([\w-]+)\.json["']/g)]
        .filter((match) => match[1] === lang)
        .map((match) => match[2])
        .sort();
      const onDisk = catalogueNamespaces(root, lang);
      return [
        ...onDisk.filter((ns) => !registered.includes(ns)).map((ns) => `${registry} : ${lang}/${ns}.json présent sur disque mais non importé`),
        ...registered.filter((ns) => !onDisk.includes(ns)).map((ns) => `${registry} : ${lang}/${ns}.json importé mais absent du disque`),
        ...(new Set(registered).size === registered.length ? [] : [`${registry} : imports ${lang} en double`]),
      ];
    });
    expect(mismatches).toEqual([]);
  });
});
