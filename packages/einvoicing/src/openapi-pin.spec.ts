import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import openapiTS, { astToString } from "openapi-typescript";
import { describe, expect, it } from "vitest";

// Preuve d'épinglage (D-02) : les trois specs de la PA sont copiées dans le dépôt et un octet modifié fait échouer
// cette spec. Aucun accès réseau : tout est lu sur disque.
const here = dirname(fileURLToPath(import.meta.url));
const openapiDir = resolve(here, "../openapi");
const PINNED_FILES = ["superpdp.json", "xp-z12-013-flow-1.3.0.json", "xp-z12-013-directory-1.3.0.json"] as const;
const GENERATED_PATH = resolve(here, "superpdp/generated/superpdp.ts");
const GENERATED_BODY_START = "export interface paths";

function sha256OfFile(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// Lit le sha256 déclaré dans PINNED.md pour une ligne de tableau commençant par le nom du fichier.
function pinnedHash(file: string): string {
  const pinned = readFileSync(resolve(openapiDir, "PINNED.md"), "utf8");
  const row = pinned.split("\n").find((line) => line.startsWith(`| \`${file}\``));
  const match = row?.match(/`([0-9a-f]{64})`/);
  if (!match) throw new Error(`sha256 introuvable dans PINNED.md pour ${file}`);
  return match[1];
}

describe("spec SUPER PDP épinglée (D-02)", () => {
  it.each(PINNED_FILES)("sha256 de %s égal à celui de PINNED.md", (file) => {
    expect(sha256OfFile(resolve(openapiDir, file))).toBe(pinnedHash(file));
  });

  it("l'en-tête des types générés cite le sha256 de la spec épinglée", () => {
    const generated = readFileSync(GENERATED_PATH, "utf8");
    expect(generated).toContain(pinnedHash("superpdp.json"));
  });

  it("une régénération des types ne produit aucun écart avec le fichier commité", async () => {
    const ast = await openapiTS(pathToFileURL(resolve(openapiDir, "superpdp.json")));
    const regenerated = astToString(ast);

    // Seuls l'en-tête (commentaires de commande et d'auto-génération) et les fins de ligne (autocrlf sous Windows) sont ignorés.
    const committed = readFileSync(GENERATED_PATH, "utf8").replace(/\r\n/g, "\n");
    const start = committed.indexOf(GENERATED_BODY_START);
    expect(start).toBeGreaterThan(-1);
    expect(committed.slice(start).trim()).toBe(regenerated.trim());
  });
});
