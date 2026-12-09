import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { transform as swcTransform } from "@swc/core";

// Options esbuild de PRODUCTION de l'API NestJS, partagées par apps/api/esbuild.mjs et par tests/ee-load.spec.ts : le spec
// natif construit avec exactement les options de l'image (alias, SWC + design:paramtypes, banner, externes, métafile).
// Bibliothèque pure : aucun build au premier niveau, aucune lecture de argv (tests/no-library-self-run.spec.ts).
// La stratégie (code workspace inliné, node_modules externes, sortie dans apps/api/dist) est décrite dans esbuild.mjs.

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, "../..");

const alias = {
  "@nolvi/db": resolve(repoRoot, "packages/shared/db/src/index.ts"),
  "@nolvi/auth": resolve(repoRoot, "packages/auth/src/index.ts"),
  "@nolvi/shared": resolve(repoRoot, "packages/shared/src/index.ts"),
  "@nolvi/crm": resolve(repoRoot, "packages/crm/src/index.ts"),
  "@nolvi/proposals": resolve(repoRoot, "packages/proposals/src/index.ts"),
  "@nolvi/ai": resolve(repoRoot, "packages/ai/src/index.ts"),
  "@nolvi/einvoicing": resolve(repoRoot, "packages/einvoicing/src/index.ts"),
  "@nolvi/edition": resolve(repoRoot, "packages/edition/src/index.ts"),
};

// Plugin SWC : esbuild N'ÉMET PAS design:paramtypes (emitDecoratorMetadata non supporté) — sans cela,
// le DI NestJS (résolution par type de paramètre) et le ValidationPipe (lecture du metatype des DTO)
// seraient cassés EN PROD. On transpile donc les .ts via @swc/core (legacyDecorator + decoratorMetadata)
// AVANT le bundling esbuild. Couvre apps/api/src + les sources @nolvi/* inlinées (controllers/DTO/service).
const swcDecoratorMetadataPlugin = {
  name: "swc-decorator-metadata",
  setup(buildApi) {
    buildApi.onLoad({ filter: /\.ts$/ }, async (args) => {
      const source = await readFile(args.path, "utf8");
      const { code, map } = await swcTransform(source, {
        filename: args.path,
        sourceMaps: true,
        jsc: {
          target: "es2021",
          parser: { syntax: "typescript", decorators: true },
          transform: { legacyDecorator: true, decoratorMetadata: true },
          keepClassNames: true,
        },
      });
      const withMap = map
        ? `${code}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString("base64")}`
        : code;
      return { contents: withMap, loader: "js" };
    });
  },
};

const banner = {
  // Banner : shim require/__dirname pour les paquets CJS chargés depuis un bundle ESM (NestJS, pg).
  js: [
    "import { createRequire as __cr } from 'node:module';",
    "import { fileURLToPath as __ftp } from 'node:url';",
    "import { dirname as __dn } from 'node:path';",
    "const require = __cr(import.meta.url);",
    "const __filename = __ftp(import.meta.url);",
    "const __dirname = __dn(__filename);",
  ].join("\n"),
};

export const apiBuildOptions = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  packages: "external", // node_modules résolus au runtime (Prisma/pg/better-auth/NestJS)
  alias,
  sourcemap: true,
  metafile: true, // lue par assertExternalsResolvable
  banner,
  plugins: [swcDecoratorMetadataPlugin], // émet design:paramtypes (DI + ValidationPipe) — cf. plugin ci-dessus
};
