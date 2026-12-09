import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertNoInlinedPackages, buildEeIfPresent } from "../apps/api/build-ee.mjs";

// Fonction partagée de construction d'ee.js (D5, EE-05) : tests sur un faux `build`, jamais le vrai esbuild. Le chargement
// natif et le vrai bundle sont prouvés par tests/ee-load.spec.ts ; ici on fixe le contrat de la fonction (entrée absente,
// options transmises, refus d'un paquet tiers inliné) et le câblage des trois scripts de build.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const API_DIST = join(ROOT, "apps/api/dist");
const INLINED_PACKAGE_INPUT = "node_modules/.pnpm/left-pad@1.3.0/node_modules/left-pad/index.js";

type FakeMetafile = {
  inputs: Record<string, unknown>;
  outputs: Record<string, { imports: Array<{ path: string; kind: string; external?: boolean }> }>;
};

type BuildCall = Record<string, unknown>;

let tempDirs: string[] = [];

function makeTempDir(prefix: string, parent: string = tmpdir()): string {
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, prefix));
  tempDirs.push(dir);
  return dir;
}

function makeRoot(withEntry: boolean): string {
  const root = makeTempDir("nolvi-ee-build-");
  if (withEntry) {
    mkdirSync(join(root, "ee/api/src"), { recursive: true });
    writeFileSync(join(root, "ee/api/src/index.ts"), "export const marker = 1;\n");
  }
  return root;
}

function fakeBuild(metafile: FakeMetafile) {
  const calls: BuildCall[] = [];
  const build = async (options: BuildCall) => {
    calls.push(options);
    return { metafile };
  };
  return { build, calls };
}

function metafileOf(inputs: string[], imports: FakeMetafile["outputs"][string]["imports"] = []): FakeMetafile {
  return {
    inputs: Object.fromEntries(inputs.map((input) => [input, { bytes: 1, imports: [] }])),
    outputs: { "dist/ee.js": { imports } },
  };
}

async function failureMessage(run: () => Promise<unknown> | unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("la fonction aurait dû échouer");
}

beforeEach(() => {
  tempDirs = [];
});

afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("buildEeIfPresent, entrée ee absente", () => {
  it("retourne false sans appeler le build", async () => {
    const root = makeRoot(false);
    const outDir = makeTempDir("nolvi-ee-build-out-");
    const { build, calls } = fakeBuild(metafileOf([]));

    const built = await buildEeIfPresent({ build, options: {}, repoRoot: root, outDir });

    expect(built).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("supprime l'ee.js et l'ee.js.map périmés du dossier de sortie, et lui seul", async () => {
    const root = makeRoot(false);
    const outDir = makeTempDir("nolvi-ee-build-out-");
    writeFileSync(join(outDir, "ee.js"), "export default {};");
    writeFileSync(join(outDir, "ee.js.map"), "{}");
    writeFileSync(join(outDir, "main.js"), "export {};");
    const { build } = fakeBuild(metafileOf([]));

    await buildEeIfPresent({ build, options: {}, repoRoot: root, outDir });

    expect(readdirSync(outDir)).toEqual(["main.js"]);
  });
});

describe("buildEeIfPresent, entrée ee présente", () => {
  it("appelle le build une fois avec l'entrée, la sortie et la métafile, sans toucher aux autres options", async () => {
    const root = makeRoot(true);
    const outDir = makeTempDir("nolvi-ee-build-out-", API_DIST);
    const { build, calls } = fakeBuild(metafileOf(["ee/api/src/index.ts"]));
    const options = { bundle: true, packages: "external", target: "node20" };

    const built = await buildEeIfPresent({ build, options, repoRoot: root, outDir });

    expect(built).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      ...options,
      metafile: true,
      entryPoints: [join(root, "ee/api/src/index.ts")],
      outfile: join(outDir, "ee.js"),
    });
  });

  it("accepte une métafile sans entrée sous node_modules et sans import externe", async () => {
    const root = makeRoot(true);
    const outDir = makeTempDir("nolvi-ee-build-out-", API_DIST);
    const { build } = fakeBuild(metafileOf(["ee/api/src/index.ts", "packages/shared/src/index.ts"]));

    await expect(buildEeIfPresent({ build, options: {}, repoRoot: root, outDir })).resolves.toBe(true);
  });

  it("accepte un paquet laissé externe : il reste un fichier séparé, non fusionné dans ee.js", async () => {
    const root = makeRoot(true);
    const outDir = makeTempDir("nolvi-ee-build-out-", API_DIST);
    const { build } = fakeBuild(
      metafileOf(["ee/api/src/index.ts"], [{ path: "@nestjs/common", kind: "import-statement", external: true }]),
    );

    await expect(buildEeIfPresent({ build, options: {}, repoRoot: root, outDir })).resolves.toBe(true);
  });

  it("refuse un ee.js dont la métafile contient un paquet tiers inliné, et nomme l'entrée fautive", async () => {
    const root = makeRoot(true);
    const outDir = makeTempDir("nolvi-ee-build-out-", API_DIST);
    const { build } = fakeBuild(metafileOf(["ee/api/src/index.ts", INLINED_PACKAGE_INPUT]));

    const message = await failureMessage(() => buildEeIfPresent({ build, options: {}, repoRoot: root, outDir }));

    expect(message).toContain(INLINED_PACKAGE_INPUT);
    expect(message).toContain("ee.js");
    expect(message).toContain("EE-05");
  });
});

describe("buildEeIfPresent, garde en échec", () => {
  // Le faux build écrit ee.js et sa source map comme esbuild, puis rend la métafile : la garde qui échoue ensuite
  // ne doit rien laisser sur le disque, sinon un `node dist/main.js` local chargerait le bundle refusé.
  function writingBuild(metafile: FakeMetafile, outDir: string) {
    return async () => {
      writeFileSync(join(outDir, "ee.js"), "export default {};");
      writeFileSync(join(outDir, "ee.js.map"), "{}");
      return { metafile };
    };
  }

  it("retire ee.js et ee.js.map quand un paquet tiers est inliné, puis relance l'erreur", async () => {
    const root = makeRoot(true);
    const outDir = makeTempDir("nolvi-ee-build-out-", API_DIST);
    writeFileSync(join(outDir, "main.js"), "export {};");
    const build = writingBuild(metafileOf(["ee/api/src/index.ts", INLINED_PACKAGE_INPUT]), outDir);

    const message = await failureMessage(() => buildEeIfPresent({ build, options: {}, repoRoot: root, outDir }));

    expect(message).toContain("EE-05");
    expect(readdirSync(outDir)).toEqual(["main.js"]);
  });

  it("retire ee.js et ee.js.map quand un import externe ne se résout pas, puis relance l'erreur", async () => {
    const root = makeRoot(true);
    const outDir = makeTempDir("nolvi-ee-build-out-", API_DIST);
    const unresolvable = [{ path: "paquet-introuvable-nolvi", kind: "import-statement", external: true }];
    const build = writingBuild(metafileOf(["ee/api/src/index.ts"], unresolvable), outDir);

    await expect(buildEeIfPresent({ build, options: {}, repoRoot: root, outDir })).rejects.toThrow();

    expect(readdirSync(outDir)).toEqual([]);
  });

  it("garde ee.js quand les deux gardes passent", async () => {
    const root = makeRoot(true);
    const outDir = makeTempDir("nolvi-ee-build-out-", API_DIST);
    const build = writingBuild(metafileOf(["ee/api/src/index.ts"]), outDir);

    await expect(buildEeIfPresent({ build, options: {}, repoRoot: root, outDir })).resolves.toBe(true);

    expect(readdirSync(outDir).sort()).toEqual(["ee.js", "ee.js.map"]);
  });
});

describe("assertNoInlinedPackages", () => {
  it("détecte aussi les séparateurs Windows", async () => {
    const input = "node_modules\\.pnpm\\left-pad@1.3.0\\node_modules\\left-pad\\index.js";

    const message = await failureMessage(() => assertNoInlinedPackages(metafileOf([input]), "dist/ee.js"));

    expect(message).toContain(input);
  });

  it("liste toutes les entrées fautives", async () => {
    const message = await failureMessage(() =>
      assertNoInlinedPackages(metafileOf([INLINED_PACKAGE_INPUT, "node_modules/other/index.js"]), "dist/ee.js"),
    );

    expect(message).toContain(INLINED_PACKAGE_INPUT);
    expect(message).toContain("node_modules/other/index.js");
  });

  it("ne confond pas un dossier au nom proche avec node_modules", () => {
    expect(() => assertNoInlinedPackages(metafileOf(["ee/api/src/my_node_modules/x.ts"]), "dist/ee.js")).not.toThrow();
  });

  it("échoue plutôt que de se taire quand la métafile est absente", async () => {
    const message = await failureMessage(() => assertNoInlinedPackages(undefined, "dist/ee.js"));

    expect(message).toContain("métafile");
  });
});

describe("D5, câblage des trois scripts de build", () => {
  const SCRIPTS = ["apps/api/esbuild.mjs", "apps/api/esbuild.dev.mjs", "e2e/build-harness.mjs"];

  it.each(SCRIPTS)("%s importe buildEeIfPresent depuis build-ee.mjs et l'appelle", (script) => {
    const source = readFileSync(join(ROOT, script), "utf8");

    expect(source).toMatch(/import \{[^}]*\bbuildEeIfPresent\b[^}]*\} from "[./]+(apps\/api\/)?build-ee\.mjs"/);
    expect(source).toMatch(/await buildEeIfPresent\(/);
  });

  it("seul apps/api/build-ee.mjs nomme le chemin de l'entrée ee", () => {
    const scripts = [
      ...readdirSync(join(ROOT, "apps/api"))
        .filter((file) => file.endsWith(".mjs"))
        .map((file) => `apps/api/${file}`),
      ...readdirSync(join(ROOT, "e2e"))
        .filter((file) => file.endsWith(".mjs"))
        .map((file) => `e2e/${file}`),
    ];

    const naming = scripts.filter((script) => readFileSync(join(ROOT, script), "utf8").includes("ee/api/src"));

    expect(naming).toEqual(["apps/api/build-ee.mjs"]);
    expect(existsSync(join(ROOT, "apps/api/build-ee.mjs"))).toBe(true);
  });
});
