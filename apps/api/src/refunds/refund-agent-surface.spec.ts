import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { moduleSpecifiers, stripComments } from "../einvoicing/agent-surface.spec";
import { WEBHOOK_EVENTS } from "../webhooks/webhook-events";

// Garde de surface des agents (v1.4 phase 2, D-21, RFD-01, AGENTS.md) : le remboursement reste une action owner de
// l'interface Nolvi. Aucune route /api/v1 (clé API), aucun outil MCP (assistant IA) ni aucun webhook sortant ne le
// déclenche, ne le lit ni ne le notifie. Ajouter un jour une telle surface fait échouer cette spec.

const API_SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REFUNDS_DIR = join(API_SRC, "refunds");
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

// Un spécificateur désigne le module des remboursements s'il pointe dans src/refunds ou nomme un fichier refund-*.
const REFUND_SPECIFIER = /(^|\/)refunds(\/|$)|(^|\/)refund-/;
const FORBIDDEN_CODE = /\brefunds\.create\b|\bRefundDispatchService\b/;

// Raisons pour lesquelles un source de la surface des agents touche aux remboursements ; liste vide si le source est propre.
export function refundLeaks(source: string, file: string): string[] {
  const leaks = moduleSpecifiers(source)
    .filter((specifier) => {
      if (REFUND_SPECIFIER.test(specifier)) return true;
      if (!specifier.startsWith(".")) return false;
      const target = resolve(dirname(file), specifier);
      return target === REFUNDS_DIR || target.startsWith(`${REFUNDS_DIR}\\`) || target.startsWith(`${REFUNDS_DIR}/`);
    })
    .map((specifier) => `import ${specifier}`);
  const code = stripComments(source);
  if (FORBIDDEN_CODE.test(code)) leaks.push("refunds.create ou RefundDispatchService");
  return leaks;
}

function leaksIn(dir: string): string[] {
  return [...walkSources(dir)].flatMap((file) =>
    refundLeaks(readFileSync(file, "utf8"), file).map((leak) => `${file.slice(API_SRC.length + 1)} : ${leak}`),
  );
}

describe("surface des agents : les remboursements n'y entrent pas (D-21)", () => {
  for (const dir of AGENT_DIRS) {
    const label = dir.slice(API_SRC.length + 1).split("\\").join("/");

    it(`parcourt de vrais sources dans apps/api/src/${label} (anti faux vert)`, () => {
      expect([...walkSources(dir)].length).toBeGreaterThan(0);
    });

    it(`aucun source de apps/api/src/${label} n'importe le module des remboursements ni n'appelle Stripe pour rembourser`, () => {
      expect(leaksIn(dir)).toEqual([]);
    });
  }

  it("le module des remboursements existe bien sous api/refunds (anti faux vert)", () => {
    expect([...walkSources(REFUNDS_DIR)].length).toBeGreaterThan(0);
  });

  it("aucun événement de webhook sortant ne concerne un remboursement", () => {
    const refundEvents = WEBHOOK_EVENTS.filter((name) => /^refund|rembours/i.test(name));
    expect(refundEvents).toEqual([]);
  });

  describe("détecteur (testé sur des sources factices)", () => {
    const FILE = join(API_SRC, "mcp", "tools", "fake.ts");

    it("repère un import relatif qui résout dans src/refunds", () => {
      expect(refundLeaks(`import { X } from "../../refunds/refund-state";`, FILE)).toContain("import ../../refunds/refund-state");
    });

    it("repère un import d'un fichier refund-* voisin", () => {
      expect(refundLeaks(`import { X } from "./refund-source";`, FILE)).toContain("import ./refund-source");
    });

    it("repère un appel refunds.create et RefundDispatchService", () => {
      expect(refundLeaks(`await stripe.refunds.create({});`, FILE)).toHaveLength(1);
      expect(refundLeaks(`constructor(private s: RefundDispatchService) {}`, FILE)).toHaveLength(1);
    });

    it("ignore une mention en commentaire et un import sans rapport", () => {
      expect(refundLeaks(`// pas de refunds.create ici\nimport { Y } from "../invoices/x";`, FILE)).toEqual([]);
    });
  });
});
