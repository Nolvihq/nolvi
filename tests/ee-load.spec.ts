import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildEeIfPresent } from "../apps/api/build-ee.mjs";
import { assertExternalsResolvable } from "../apps/api/check-bundle-externals.mjs";
import { apiBuildOptions } from "../apps/api/esbuild-options.mjs";

// Preuve native du chargement d'ee.js (D5, D6, D7, hypothèse A9 de la recherche). vitest remplace import() par son
// propre exécuteur de modules : seul un vrai processus Node prouve qu'un bundle construit avec les options de
// production importe l'ee.js posé à côté de lui, et seulement après une clé valide.
//
// La sortie vit sous apps/api/dist pour que @nestjs/common se résolve depuis apps/api/node_modules, comme pour main.js.
// L'arbre « ee/ » est une fixture dans os.tmpdir() : ce plan ne crée pas le vrai ee/. Les clés sont éphémères.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE_ENTRY = join(ROOT, "tests/fixtures/ee-entry.fixture.ts");
const SMOKE_ENTRY = join(ROOT, "tests/fixtures/ee-load-entry.ts");
const SMOKE_OUT_DIR = join(ROOT, "apps/api/dist/ee-load-smoke");
const SETUP_TIMEOUT_MS = 120_000;
const RUN_TIMEOUT_MS = 30_000;

type Outcome = { loaded: boolean; moduleName: string | null; evaluated: boolean; reason: string | null };

let eeTree: string;
let emptyTree: string;
let emptyOut: string;
let smokeBundle: string;
let builtWithEe: boolean;

function runCase(name: string): Outcome {
  const run = spawnSync(process.execPath, [smokeBundle], {
    env: { ...process.env, EE_LOAD_CASE: name },
    encoding: "utf8",
    timeout: RUN_TIMEOUT_MS,
  });
  expect(run.status, `processus natif en échec : ${run.stderr}`).toBe(0);
  const lastLine = run.stdout.trim().split("\n").pop() ?? "";
  return JSON.parse(lastLine) as Outcome;
}

beforeAll(async () => {
  eeTree = mkdtempSync(join(tmpdir(), "nolvi-ee-load-"));
  emptyTree = mkdtempSync(join(tmpdir(), "nolvi-ee-load-empty-"));
  emptyOut = join(emptyTree, "out");
  mkdirSync(join(eeTree, "ee/api/src"), { recursive: true });
  copyFileSync(FIXTURE_ENTRY, join(eeTree, "ee/api/src/index.ts"));
  rmSync(SMOKE_OUT_DIR, { recursive: true, force: true });
  mkdirSync(SMOKE_OUT_DIR, { recursive: true });

  builtWithEe = await buildEeIfPresent({ build, options: apiBuildOptions, repoRoot: eeTree, outDir: SMOKE_OUT_DIR });

  smokeBundle = join(SMOKE_OUT_DIR, "entry.mjs");
  const result = await build({ ...apiBuildOptions, entryPoints: [SMOKE_ENTRY], outfile: smokeBundle });
  assertExternalsResolvable(result.metafile, smokeBundle);
}, SETUP_TIMEOUT_MS);

afterAll(() => {
  rmSync(SMOKE_OUT_DIR, { recursive: true, force: true });
  rmSync(eeTree, { recursive: true, force: true });
  rmSync(emptyTree, { recursive: true, force: true });
});

describe("buildEeIfPresent", () => {
  it("construit ee.js quand ee/api/src/index.ts existe", () => {
    expect(builtWithEe).toBe(true);
    expect(existsSync(join(SMOKE_OUT_DIR, "ee.js"))).toBe(true);
  });

  it("ne construit rien et n'écrit pas ee.js quand l'arbre n'a pas d'ee/", async () => {
    const built = await buildEeIfPresent({ build, options: apiBuildOptions, repoRoot: emptyTree, outDir: emptyOut });
    expect(built).toBe(false);
    expect(existsSync(join(emptyOut, "ee.js"))).toBe(false);
  });
});

describe("chargement natif d'ee.js (processus Node, pas vitest)", () => {
  it("clé valide : importe l'ee.js voisin et obtient le module de l'entrée ee", () => {
    expect(runCase("valid")).toEqual({ loaded: true, moduleName: "FixtureEnterpriseModule", evaluated: true, reason: null });
  });

  it("signature altérée : ee.js n'est jamais évalué", () => {
    expect(runCase("tampered")).toEqual({ loaded: false, moduleName: null, evaluated: false, reason: "signature" });
  });

  it("kid inconnu : ee.js n'est jamais évalué", () => {
    expect(runCase("unknown-kid")).toEqual({ loaded: false, moduleName: null, evaluated: false, reason: "unknown-kid" });
  });

  it("clé expirée au-delà de la tolérance d'horloge : ee.js n'est jamais évalué", () => {
    expect(runCase("expired")).toEqual({ loaded: false, moduleName: null, evaluated: false, reason: "expired" });
  });
});
