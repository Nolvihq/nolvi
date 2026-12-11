import { build } from "esbuild";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { copyI18nCatalogues } from "../apps/api/copy-i18n.mjs";
import { assertExternalsResolvable } from "../apps/api/check-bundle-externals.mjs";
import { buildEeIfPresent } from "../apps/api/build-ee.mjs";

// Bundle du harness UAT (e2e/serve-test-app.ts) en un module ESM exécutable par `node`.
//
// Pourquoi pas `tsx` : esbuild n'émet pas `design:paramtypes` (emitDecoratorMetadata), or le DI NestJS et le
// ValidationPipe en dépendent. On reprend donc le pipeline SWC de apps/api/esbuild.dev.mjs (même alias @nolvi/*).
//
// Particularités :
//  - sortie dans apps/api/dist/e2e/ : les paquets (externes) se résolvent via apps/api/node_modules, puis la racine ;
//  - `import.meta.url` est figé sur l'URL du fichier SOURCE d'origine : tests/setup/migrations.ts, i18n.module.ts,
//    etc. calculent des chemins relatifs à leur propre emplacement, qui casseraient une fois inlinés dans le bundle.
//
// ee.js (D5) : si ee/ existe, la fonction partagée buildEeIfPresent le construit à côté du bundle (dist/e2e/ee.js) avec les
// mêmes options, puis vérifie ses imports externes comme en production. Au run, l'UAT reste pourtant en édition libre :
// aucune clé de licence n'est posée en e2e, et `import.meta.url` est figé sur l'URL du fichier source, donc le chargeur
// (EditionModule) cherche ee.js dans apps/api/src/edition/ et non à côté du bundle. C'est le comportement voulu de l'UAT,
// pas un écart : l'édition libre est ce que le parcours e2e doit exercer.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const apiDir = resolve(repoRoot, "apps/api");

export const HARNESS_BUNDLE = resolve(apiDir, "dist/e2e/serve-test-app.mjs");

const requireFromApi = createRequire(resolve(apiDir, "package.json"));
const { transform: swcTransform } = requireFromApi("@swc/core");

const PACKAGE_ENTRIES = {
  "@nolvi/shared": "packages/shared/src/index.ts",
  "@nolvi/db": "packages/shared/db/src/index.ts",
  "@nolvi/auth": "packages/auth/src/index.ts",
  "@nolvi/crm": "packages/crm/src/index.ts",
  "@nolvi/proposals": "packages/proposals/src/index.ts",
  "@nolvi/projects": "packages/projects/src/index.ts",
  "@nolvi/timetrack": "packages/timetrack/src/index.ts",
  "@nolvi/invoicing": "packages/invoicing/src/index.ts",
  "@nolvi/portal": "packages/portal/src/index.ts",
  "@nolvi/ai": "packages/ai/src/index.ts",
  "@nolvi/einvoicing": "packages/einvoicing/src/index.ts",
  "@nolvi/payments": "packages/payments/src/index.ts",
  "@nolvi/edition": "packages/edition/src/index.ts",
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

// Options communes au bundle du harnais et à ee.js : tout sauf le point d'entrée et le fichier de sortie.
const harnessBuildOptions = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  packages: "external",
  alias,
  banner,
  sourcemap: "inline",
  logLevel: "warning",
  metafile: true,
  plugins: [swcDecoratorMetadataPlugin],
};

export async function buildHarness() {
  const result = await build({
    ...harnessBuildOptions,
    entryPoints: [resolve(repoRoot, "e2e/serve-test-app.ts")],
    outfile: HARNESS_BUNDLE,
  });
  // Le harnais résout les paquets comme le bundle de production : une dépendance non déclarée dans apps/api fait échouer
  // le build ici, comme dans apps/api/esbuild.mjs, au lieu d'être masquée (G-07-1).
  assertExternalsResolvable(result.metafile, HARNESS_BUNDLE);
  // Catalogues i18n à côté du bundle (__dirname du bundle = dist/e2e) : sinon les clés ressortent brutes.
  await copyI18nCatalogues(dirname(HARNESS_BUNDLE));
  await buildEeIfPresent({ build, options: harnessBuildOptions, repoRoot, outDir: dirname(HARNESS_BUNDLE) });
  return HARNESS_BUNDLE;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildHarness();
  console.log(HARNESS_BUNDLE);
}
