import { describe, expect, it } from "vitest";
import {
  type CatalogueRoot,
  cataloguePath,
  extractApiKeys,
  extractTranslationKeys,
  fileExists,
  findApiKeys,
  findTranslationKeys,
  hasKey,
  isInScope,
  isSpec,
  listFiles,
  readJson,
  readText,
  scopePrefixes,
  splitApiKey,
  splitWebKey,
} from "./support/i18n-scan";

// Garde d'existence des clés littérales (I18N-01, D-22) : un t("ns:clé") du web ou du portail, ou une clé d'API
// (i18nKey, translate, i18nValidationMessage) doit exister dans le catalogue FR. Attrape les fautes de frappe des
// plans de zone en parallèle avant qu'elles n'atteignent un utilisateur.
// Périmètre ciblé : I18N_SCOPE (préfixes) limite le balayage aux fichiers sources d'un plan, sans plancher.
// Lecture du système de fichiers seulement : aucune base, aucun réseau.

// --- Cas unitaires ----------------------------------------------------------------------------------------------

describe("extractTranslationKeys", () => {
  it("lit la clé littérale d'un appel t()", () => {
    expect(extractTranslationKeys('t("invoice:status.draft")')).toEqual(["invoice:status.draft"]);
  });

  it("lit i18n.t() et les guillemets simples ou backticks sans interpolation", () => {
    expect(extractTranslationKeys("i18n.t('a:b'); t(`c:d`, { n: 1 })")).toEqual(["a:b", "c:d"]);
  });

  it("saute un gabarit avec ${} et une clé dynamique", () => {
    expect(extractTranslationKeys("t(`invoice:status.${status}`); t(key)")).toEqual([]);
  });

  it("ignore un appel dans un commentaire et un autre objet nommé t", () => {
    expect(extractTranslationKeys('// t("a:b")\nconst x = obj.t("c:d"); split("e:f")')).toEqual([]);
  });

  it("lit l'attribut i18nKey d'un composant Trans", () => {
    expect(extractTranslationKeys('<Trans i18nKey="legal:consent.label" />')).toEqual(["legal:consent.label"]);
  });

  it("donne la ligne de chaque clé", () => {
    expect(findTranslationKeys('const a = 1;\nt("x:y")')).toEqual([{ line: 2, key: "x:y" }]);
  });
});

describe("extractApiKeys", () => {
  it("lit i18nKey, translate et i18nValidationMessage", () => {
    const source = [
      'throw new NotFoundException({ i18nKey: "api.invoices.not_found" });',
      'await i18n.translate("common.errors.forbidden", { lang });',
      '@IsString({ message: i18nValidationMessage("common.validation.IS_STRING") })',
    ].join("\n");
    expect(extractApiKeys(source)).toEqual(["api.invoices.not_found", "common.errors.forbidden", "common.validation.IS_STRING"]);
    expect(findApiKeys(source).map((entry) => entry.line)).toEqual([1, 2, 3]);
  });

  it("saute une clé dynamique", () => {
    expect(extractApiKeys("i18n.translate(`api.${code}`); i18n.translate(key)")).toEqual([]);
  });
});

describe("splitWebKey et splitApiKey", () => {
  it("sépare l'espace de noms du chemin web", () => {
    expect(splitWebKey("invoice:status.draft")).toEqual({ namespace: "invoice", path: "status.draft" });
  });

  it("refuse une clé web sans espace de noms", () => {
    expect(splitWebKey("status.draft")).toBeNull();
  });

  it("résout une clé d'API : premier segment = fichier, reste = chemin", () => {
    expect(splitApiKey("api.invoices.not_found")).toEqual({ file: "api", path: "invoices.not_found" });
    expect(splitApiKey("api")).toBeNull();
  });
});

describe("hasKey", () => {
  const json = { a: { b: "x" }, time: { hours_one: "{{count}} heure", hours_other: "{{count}} heures" } };

  it("trouve un chemin exact", () => {
    expect(hasKey(json, "a.b")).toBe(true);
    expect(hasKey(json, "a.c")).toBe(false);
  });

  it("résout une clé pluriel par ses formes _one et _other", () => {
    expect(hasKey(json, "time.hours")).toBe(true);
    expect(hasKey({ time: { hours_one: "x" } }, "time.hours")).toBe(false);
  });
});

// --- Balayage réel ----------------------------------------------------------------------------------------------

const prefixes = scopePrefixes();
const scoped = prefixes !== null;

const sourceFiles = (dirs: string[]): string[] =>
  dirs
    .flatMap((dir) => listFiles(dir, (path) => /\.tsx?$/.test(path) && !isSpec(path)))
    .filter((path) => !scoped || isInScope(path, prefixes));

const catalogueCache = new Map<string, unknown>();
function catalogue(path: string): unknown {
  if (!catalogueCache.has(path)) catalogueCache.set(path, fileExists(path) ? readJson(path) : undefined);
  return catalogueCache.get(path);
}

interface Occurrence {
  readonly path: string;
  readonly line: number;
  readonly key: string;
}

function webOccurrences(root: Extract<CatalogueRoot, "web" | "portal">): Occurrence[] {
  return sourceFiles([`apps/${root}/src`]).flatMap((path) =>
    findTranslationKeys(readText(path)).map(({ line, key }) => ({ path, line, key })),
  );
}

function apiOccurrences(): Occurrence[] {
  const packageSources = listFiles("packages", (path) => /^packages\/[^/]+\/src\//.test(path) && /\.tsx?$/.test(path) && !isSpec(path));
  const dirs = ["apps/api/src"];
  const files = [...sourceFiles(dirs), ...packageSources.filter((path) => !scoped || isInScope(path, prefixes))];
  return files.flatMap((path) => findApiKeys(readText(path)).map(({ line, key }) => ({ path, line, key })));
}

function missingWebKeys(root: Extract<CatalogueRoot, "web" | "portal">, occurrences: Occurrence[]): string[] {
  return occurrences.flatMap(({ path, line, key }) => {
    const parts = splitWebKey(key);
    if (!parts) return [`${path}:${line}: ${key} : clé sans espace de noms`];
    const file = cataloguePath(root, "fr", parts.namespace);
    const json = catalogue(file);
    if (json === undefined) return [`${path}:${line}: ${key} : espace de noms « ${parts.namespace} » absent (${file})`];
    return hasKey(json, parts.path) ? [] : [`${path}:${line}: ${key} : clé absente de ${file}`];
  });
}

function missingApiKeys(occurrences: Occurrence[]): string[] {
  return occurrences.flatMap(({ path, line, key }) => {
    const parts = splitApiKey(key);
    if (!parts) return [`${path}:${line}: ${key} : clé d'API sans fichier de catalogue`];
    const file = cataloguePath("api", "fr", parts.file);
    const json = catalogue(file);
    if (json === undefined) return [`${path}:${line}: ${key} : fichier ${file} absent`];
    return hasKey(json, parts.path) ? [] : [`${path}:${line}: ${key} : clé absente de ${file}`];
  });
}

describe("clés littérales : web, portail, API et packages", () => {
  const web = webOccurrences("web");
  const portal = webOccurrences("portal");
  const api = apiOccurrences();

  it("toute clé t() du web a un espace de noms et existe dans le catalogue FR", () => {
    expect(missingWebKeys("web", web)).toEqual([]);
  });

  it("toute clé t() du portail a un espace de noms et existe dans le catalogue FR", () => {
    expect(missingWebKeys("portal", portal)).toEqual([]);
  });

  it("toute clé d'API (apps/api et packages) existe dans le catalogue FR", () => {
    expect(missingApiKeys(api)).toEqual([]);
  });

  it.skipIf(scoped)("le balayage ne passe pas à vide (au moins une clé web et une clé d'API)", () => {
    expect(web.length).toBeGreaterThanOrEqual(1);
    expect(api.length).toBeGreaterThanOrEqual(1);
  });
});
