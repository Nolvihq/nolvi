import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Un service déclaré dans les `providers` de deux modules Nest existe en deux instances dans le même processus.
// Pour PdfService, c'était un second Chromium (~250 Mo) ; pour StorageService, un second client MinIO.
// Un service partagé se déclare une fois (DomainServicesModule) et s'importe. Les tableaux étalés (...X_PROVIDERS)
// ne sont pas lus ici : seuls les noms de classe écrits directement dans `providers: [...]` le sont.

const ROOT = join(__dirname, "..");
const API_SRC = join(ROOT, "apps/api/src");

function moduleFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return moduleFiles(path);
    return /\.module\.ts$/.test(entry.name) ? [path] : [];
  });
}

function classNames(list: string): string[] {
  return list
    .split(",")
    .map((item) => item.trim())
    .filter((item) => /^[A-Z]\w*$/.test(item));
}

// `providers: [A, B]` ou `providers: LISTE` avec `const LISTE = [A, B]` dans le même fichier.
function declaredProviders(source: string): string[] {
  const code = source.replace(/\/\/.*$/gm, "");
  const literal = [...code.matchAll(/providers:\s*\[([\s\S]*?)\]/g)].flatMap((match) => classNames(match[1]));
  const named = [...code.matchAll(/providers:\s*([A-Z_][A-Z0-9_]*)\b/g)].flatMap((match) => {
    const list = new RegExp(`const ${match[1]}\\s*=\\s*\\[([\\s\\S]*?)\\]`).exec(code);
    return list ? classNames(list[1]) : [];
  });
  return [...literal, ...named];
}

describe("API : un service n'est fourni que par un seul module", () => {
  it("aucune classe n'apparaît dans les providers de deux modules", () => {
    const owners = new Map<string, string[]>();
    for (const file of moduleFiles(API_SRC)) {
      for (const name of new Set(declaredProviders(readFileSync(file, "utf8")))) {
        owners.set(name, [...(owners.get(name) ?? []), relative(ROOT, file)]);
      }
    }
    const duplicated = [...owners].filter(([, files]) => files.length > 1).map(([name, files]) => `${name}: ${files.join(", ")}`);
    expect(duplicated).toEqual([]);
  });

  it("lit bien les providers d'AppModule (la garde ne passe pas à vide)", () => {
    const appModule = readFileSync(join(API_SRC, "app.module.ts"), "utf8");
    expect(declaredProviders(appModule)).toContain("InvoicingService");
    expect(declaredProviders(readFileSync(join(API_SRC, "domain-services.module.ts"), "utf8"))).toContain("PdfService");
  });
});
