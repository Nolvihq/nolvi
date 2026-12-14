import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Garde de surface des agents (EINV-02, D-13, AGENTS.md) : la transmission à la plateforme agréée reste une action de
// l'interface Nolvi, réservée à l'owner. Aucune route /api/v1 (clé API) ni outil MCP (assistant IA) ne la déclenche,
// ne la renvoie, ne la teste ni ne déconnecte la plateforme. Ajouter un jour une telle surface fait échouer cette spec.

const API_SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EINVOICING_DIR = join(API_SRC, "einvoicing");
const AGENT_DIRS = ["v1", "mcp"].map((name) => join(API_SRC, name));
const SOURCE_EXTENSIONS = [".ts", ".tsx"];

function isSpecFile(name: string): boolean {
  return /\.(spec|test)\.[cm]?[jt]sx?$/.test(name);
}

function* walkSources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") yield* walkSources(full);
    } else if (SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext)) && !isSpecFile(entry.name)) {
      yield full;
    }
  }
}

// Les commentaires sont retirés d'abord : une mention en prose (par exemple « pas de route einvoicing ») ne compte pas.
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|(^|[^:\\])\/\/.*$/gm, "$1");
}

// Spécificateurs de module : import/export ... from, import("..."), require("..."), import "...".
export function moduleSpecifiers(source: string): string[] {
  const code = stripComments(source);
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s*["']([^"']+)["']/g,
  ];
  const found = new Set<string>();
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) found.add(match[1]);
  }
  return [...found];
}

const FORBIDDEN_SPECIFIER = /^@nolvi\/einvoicing(\/|$)|\/einvoicing(\/|$)/;
// \b : « timeInvoice » ou « invoices » ne déclenchent pas la garde, seuls einvoice(s) et einvoicing comme mots entiers.
const FORBIDDEN_ROUTE_TEXT = /\beinvoic|\btransmissions\//i;

// Raisons pour lesquelles un source de la surface des agents touche l'e-invoicing ; liste vide si le source est propre.
export function einvoicingLeaks(source: string): string[] {
  const leaks = moduleSpecifiers(source)
    .filter((specifier) => FORBIDDEN_SPECIFIER.test(specifier))
    .map((specifier) => `import ${specifier}`);
  const code = stripComments(source);
  if (FORBIDDEN_ROUTE_TEXT.test(code)) leaks.push("route ou nom e-invoicing / transmissions/");
  return leaks;
}

function leaksIn(dir: string): string[] {
  return [...walkSources(dir)].flatMap((file) =>
    einvoicingLeaks(readFileSync(file, "utf8")).map((leak) => `${file.slice(API_SRC.length + 1)} : ${leak}`),
  );
}

describe("surface des agents : l'e-invoicing n'y entre pas (D-13)", () => {
  for (const dir of AGENT_DIRS) {
    const label = dir.slice(API_SRC.length + 1).split("\\").join("/");

    it(`parcourt de vrais sources dans apps/api/src/${label} (anti faux vert)`, () => {
      expect([...walkSources(dir)].length).toBeGreaterThan(0);
    });

    it(`aucun source de apps/api/src/${label} n'importe l'e-invoicing ni n'expose une route de transmission`, () => {
      expect(leaksIn(dir)).toEqual([]);
    });
  }

  it("les contrôleurs e-invoicing existent et vivent sous api/einvoicing, jamais sous api/v1", () => {
    const controllers = [...walkSources(EINVOICING_DIR)].filter((file) => file.endsWith(".controller.ts"));
    expect(controllers.length).toBeGreaterThan(0);
    for (const file of controllers) {
      const code = stripComments(readFileSync(file, "utf8"));
      // @V1Controller("x") monte sous api/v1/x : son segment ne commence pas par api/einvoicing, il échoue donc ici.
      const prefixes = [...code.matchAll(/@(?:V1)?Controller\(\s*["']([^"']*)["']\s*\)/g)].map((match) => match[1]);
      expect(prefixes.length, `${file} sans @Controller`).toBeGreaterThan(0);
      for (const prefix of prefixes) {
        expect(prefix.startsWith("api/einvoicing"), `${file} : ${prefix}`).toBe(true);
        expect(prefix.startsWith("api/v1")).toBe(false);
      }
    }
  });

  it("aucun contrôleur e-invoicing n'utilise ApiKeyGuard (session et rôle seulement)", () => {
    const withApiKey = [...walkSources(EINVOICING_DIR)]
      .filter((file) => /ApiKey(Guard|Throttler)/.test(stripComments(readFileSync(file, "utf8"))))
      .map((file) => file.slice(API_SRC.length + 1));
    expect(withApiKey).toEqual([]);
  });

  describe("détecteur (testé sur des sources factices)", () => {
    it("repère un import de @nolvi/einvoicing", () => {
      expect(einvoicingLeaks(`import { PaPort } from "@nolvi/einvoicing";`)).toContain("import @nolvi/einvoicing");
    });

    it("repère un import par chemin relatif contenant /einvoicing/", () => {
      expect(einvoicingLeaks(`import { X } from "../einvoicing/transmission-dispatch.service";`)).toContain(
        "import ../einvoicing/transmission-dispatch.service",
      );
    });

    it("repère un import dynamique et un require", () => {
      expect(einvoicingLeaks(`const m = await import("@nolvi/einvoicing");`)).toHaveLength(2);
      expect(einvoicingLeaks(`const m = require("../einvoicing/x");`).length).toBeGreaterThan(0);
    });

    it("repère une chaîne de route de renvoi", () => {
      expect(einvoicingLeaks(`@Post("transmissions/:id/retry")`)).toHaveLength(1);
      expect(einvoicingLeaks(`@Controller("api/v1/einvoicing")`)).toHaveLength(1);
    });

    it("ignore une mention en commentaire et les noms voisins (timeInvoice, invoices)", () => {
      expect(einvoicingLeaks(`// pas de route einvoicing ici\n/* transmissions/ */\nconst x = 1;`)).toEqual([]);
      expect(einvoicingLeaks(`import { registerTimeInvoiceWriteTools } from "./tools/write-time-invoices";`)).toEqual([]);
    });
  });
});
