import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EXPORT_MANIFEST, excludedModelReasons } from "./export-manifest";

// Le manifeste classe chaque modèle de schema.prisma : inclus (avec son périmètre) ou exclu (avec la raison).
// Un modèle ajouté plus tard sans entrée fait échouer cette suite. Les noms sont lus dans le schéma par
// expression régulière : Prisma.dmmf n'est pas garanti par le client Prisma 7 du dépôt.

const SCHEMA = resolve(__dirname, "../../../../packages/shared/db/prisma/schema.prisma");
const SENSITIVE_COLUMN = /hash|secret|token|password/i;
const CATALOGUES = resolve(__dirname, "../i18n");

// Résout une clé « exports.a.b » dans le catalogue de la langue, sans nestjs-i18n (lecture de fichier seulement).
function catalogueTranslator(lang: "fr" | "en"): (key: string) => string {
  const json = JSON.parse(readFileSync(resolve(CATALOGUES, lang, "exports.json"), "utf8")) as Record<string, unknown>;
  return (key) => {
    const path = key.replace(/^exports\./, "").split(".");
    const found = path.reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], json);
    return typeof found === "string" ? found : key;
  };
}

interface SchemaField {
  name: string;
  type: string;
}

function readSchemaModels(): Map<string, SchemaField[]> {
  const source = readFileSync(SCHEMA, "utf8");
  const models = new Map<string, SchemaField[]>();
  for (const match of source.matchAll(/^model (\w+) \{\r?\n([\s\S]*?)^\}/gm)) {
    const fields: SchemaField[] = [];
    for (const line of match[2].split(/\r?\n/)) {
      const code = line.split("//")[0].trim();
      if (code === "" || code.startsWith("@@")) continue;
      const [name, type] = code.split(/\s+/);
      if (name && type) fields.push({ name, type: type.replace(/[?[\]]/g, "") });
    }
    models.set(match[1], fields);
  }
  return models;
}

describe("manifeste d'export RGPD", () => {
  const models = readSchemaModels();

  it("lit au moins un modèle dans schema.prisma", () => {
    expect(models.size).toBeGreaterThan(0);
    expect(models.has("Organization")).toBe(true);
  });

  it("classe chaque modèle de schema.prisma", () => {
    const missing = [...models.keys()].filter((name) => !(name in EXPORT_MANIFEST));

    expect(missing).toEqual([]);
  });

  it("ne vise aucun modèle absent du schéma", () => {
    const unknown = Object.keys(EXPORT_MANIFEST).filter((name) => !models.has(name));

    expect(unknown).toEqual([]);
  });

  it.each(["fr", "en"] as const)("donne une raison non vide à chaque exclusion, en %s", (lang) => {
    const reasons = excludedModelReasons(catalogueTranslator(lang));
    const withoutReason = reasons.filter(({ reason }) => reason.trim() === "" || reason.startsWith("exports."));

    expect(reasons.length).toBeGreaterThan(0);
    expect(withoutReason).toEqual([]);
  });

  it("garde la raison française d'avant et donne une raison anglaise distincte", () => {
    const french = excludedModelReasons(catalogueTranslator("fr"));
    const english = excludedModelReasons(catalogueTranslator("en"));

    expect(french.find(({ model }) => model === "OrgExport")?.reason).toBe(
      "Métadonnées des exports eux-mêmes ; l'archive n'est pas son propre contenu.",
    );
    expect(english.find(({ model }) => model === "OrgExport")?.reason).toBe(
      "Metadata of the exports themselves; the archive is not its own content.",
    );
    expect(english.map(({ reason }) => reason)).not.toEqual(french.map(({ reason }) => reason));
    expect(english.map(({ model }) => model)).toEqual(french.map(({ model }) => model));
  });

  it("retire de chaque modèle inclus toute colonne hash, secret, token ou password", () => {
    const modelNames = new Set(models.keys());
    const unprotected: string[] = [];
    for (const [name, entry] of Object.entries(EXPORT_MANIFEST)) {
      if (!entry.include) continue;
      for (const field of models.get(name) ?? []) {
        if (modelNames.has(field.type) || !SENSITIVE_COLUMN.test(field.name)) continue;
        if (!entry.omit.includes(field.name)) unprotected.push(`${name}.${field.name}`);
      }
    }

    expect(unprotected).toEqual([]);
  });

  it("n'omet que des colonnes qui existent dans le modèle", () => {
    const unknownOmits: string[] = [];
    for (const [name, entry] of Object.entries(EXPORT_MANIFEST)) {
      if (!entry.include) continue;
      const columns = new Set((models.get(name) ?? []).map((field) => field.name));
      for (const column of entry.omit) if (!columns.has(column)) unknownOmits.push(`${name}.${column}`);
    }

    expect(unknownOmits).toEqual([]);
  });

  it("retire les empreintes d'authentification nommées par le plan", () => {
    const omitOf = (name: string) => {
      const entry = EXPORT_MANIFEST[name];
      return entry?.include ? entry.omit : [];
    };

    expect(omitOf("ApiKey")).toContain("keyHash");
    expect(omitOf("WebhookEndpoint")).toContain("secret");
    expect(omitOf("PortalSession")).toContain("tokenHash");
  });

  it("rattache chaque modèle sans orgId à un parent existant du schéma", () => {
    const broken: string[] = [];
    for (const [name, entry] of Object.entries(EXPORT_MANIFEST)) {
      if (!entry.include || entry.scope.kind !== "parent") continue;
      const parentFields = models.get(entry.scope.parentTable);
      const hasParentOrg = parentFields?.some((field) => field.name === "orgId") ?? false;
      const hasFk = models.get(name)?.some((field) => field.name === (entry.scope as { fk: string }).fk) ?? false;
      if (!hasParentOrg || !hasFk) broken.push(name);
    }

    expect(broken).toEqual([]);
  });

  it("borne par orgId tout modèle qui porte la colonne orgId", () => {
    const wrong: string[] = [];
    for (const [name, entry] of Object.entries(EXPORT_MANIFEST)) {
      if (!entry.include || entry.scope.kind === "self") continue;
      const hasOrgId = models.get(name)?.some((field) => field.name === "orgId") ?? false;
      if (hasOrgId !== (entry.scope.kind === "org")) wrong.push(name);
    }

    expect(wrong).toEqual([]);
  });

  it("n'a pas deux modèles écrits dans le même fichier", () => {
    const files = Object.values(EXPORT_MANIFEST).flatMap((entry) => (entry.include ? [entry.file] : []));

    expect(new Set(files).size).toBe(files.length);
  });
});
