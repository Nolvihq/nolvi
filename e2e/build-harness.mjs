import { build } from "esbuild";
import { createRequire } from "node:module";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { copyI18nCatalogues } from "../apps/api/copy-i18n.mjs";

// Bundle du harness UAT (e2e/serve-test-app.ts) en un module ESM exécutable par `node`.
//
// Pourquoi pas `tsx` : esbuild n'émet pas `design:paramtypes` (emitDecoratorMetadata), or le DI NestJS et le
// ValidationPipe en dépendent. On reprend donc le pipeline SWC de apps/api/esbuild.dev.mjs (même alias @kessel/*).
//
// Particularités :
//  - sortie dans apps/api/dist/e2e/ : les paquets (externes) se résolvent via apps/api/node_modules, puis la racine ;
//  - `import.meta.url` est figé sur l'URL du fichier SOURCE d'origine : tests/setup/migrations.ts, i18n.module.ts,
//    etc. calculent des chemins relatifs à leur propre emplacement, qui casseraient une fois inlinés dans le bundle.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const apiDir = resolve(repoRoot, "apps/api");

export const HARNESS_BUNDLE = resolve(apiDir, "dist/e2e/serve-test-app.mjs");

const requireFromApi = createRequire(resolve(apiDir, "package.json"));
const { transform: swcTransform } = requireFromApi("@swc/core");

const PACKAGE_ENTRIES = {
  "@kessel/shared": "packages/shared/src/index.ts",
  "@kessel/db": "packages/shared/db/src/index.ts",
  "@kessel/auth": "packages/auth/src/index.ts",
  "@kessel/crm": "packages/crm/src/index.ts",
  "@kessel/proposals": "packages/proposals/src/index.ts",
  "@kessel/projects": "packages/projects/src/index.ts",
  "@kessel/timetrack": "packages/timetrack/src/index.ts",
  "@kessel/invoicing": "packages/invoicing/src/index.ts",
  "@kessel/portal": "packages/portal/src/index.ts",
  "@kessel/ai": "packages/ai/src/index.ts",
  "@kessel/einvoicing": "packages/einvoicing/src/index.ts",
  "@kessel/payments": "packages/payments/src/index.ts",
};

const alias = Object.fromEntries(Object.entries(PACKAGE_ENTRIES).map(([name, rel]) => [name, resolve(repoRoot, rel)]));

const swcDecoratorMetadataPlugin = {
  name: "swc-decorator-metadata",
  setup(buildApi) {
    buildApi.onLoad({ filter: /\.ts$/ }, async (args) => {
      const source = await readFile(args.path, "utf8");
      const { code } = await swcTransform(source, {
        filename: args.path,
        jsc: {
          target: "es2021",
          parser: { syntax: "typescript", decorators: true },
          transform: { legacyDecorator: true, decoratorMetadata: true },
          keepClassNames: true,
        },
      });
      const sourceUrl = JSON.stringify(pathToFileURL(args.path).href);
      return { contents: code.replaceAll("import.meta.url", sourceUrl), loader: "js" };
    });
  },
};


// Paquets propres à un paquet du monorepo (ex. @better-auth/oauth-provider, dépendance de packages/auth seulement) :
// absents de apps/api/node_modules, donc introuvables depuis le bundle posé dans apps/api/dist. Ils restent externes,
// mais leur point d'entrée est résolu depuis le paquet importeur et émis en URL de fichier.
function findPackageDir(startDir, name) {
  for (let dir = startDir; ; dir = dirname(dir)) {
    const candidate = resolve(dir, "node_modules", name);
    if (existsSync(resolve(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) return null;
  }
}

function packageEntry(packageDir) {
  const manifest = JSON.parse(readFileSync(resolve(packageDir, "package.json"), "utf8"));
  const root = manifest.exports?.["."];
  const entry = typeof root === "string" ? root : (root?.import ?? root?.node ?? root?.default ?? manifest.main);
  return resolve(packageDir, typeof entry === "string" ? entry : (entry?.default ?? "index.js"));
}

const workspaceOnlyPackagesPlugin = {
  name: "workspace-only-packages",
  setup(buildApi) {
    buildApi.onResolve({ filter: /^@?[a-z][^/]*(\/[^/]+)?$/ }, (args) => {
      if (args.kind === "entry-point" || !args.importer.startsWith(resolve(repoRoot, "packages"))) return undefined;
      if (args.path.startsWith("node:") || args.path.startsWith("@kessel/")) return undefined;
      if (findPackageDir(apiDir, args.path)) return undefined;
      const packageDir = findPackageDir(args.resolveDir, args.path);
      if (!packageDir) return undefined;
      return { path: pathToFileURL(packageEntry(packageDir)).href, external: true };
    });
  },
};

const banner = {
  js: [
    "import { createRequire as __cr } from 'node:module';",
    "import { fileURLToPath as __ftp } from 'node:url';",
    "import { dirname as __dn } from 'node:path';",
    "const require = __cr(import.meta.url);",
    "const __filename = __ftp(import.meta.url);",
    "const __dirname = __dn(__filename);",
  ].join("\n"),
};

export async function buildHarness() {
  await build({
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    packages: "external",
    alias,
    banner,
    sourcemap: "inline",
    logLevel: "warning",
    plugins: [workspaceOnlyPackagesPlugin, swcDecoratorMetadataPlugin],
    entryPoints: [resolve(repoRoot, "e2e/serve-test-app.ts")],
    outfile: HARNESS_BUNDLE,
  });
  // Catalogues i18n à côté du bundle (__dirname du bundle = dist/e2e) : sinon les clés ressortent brutes.
  await copyI18nCatalogues(dirname(HARNESS_BUNDLE));
  return HARNESS_BUNDLE;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildHarness();
  console.log(HARNESS_BUNDLE);
}
