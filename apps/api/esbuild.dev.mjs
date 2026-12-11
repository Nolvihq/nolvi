import { build, context } from "esbuild";
import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { copyI18nCatalogues } from "./copy-i18n.mjs";
import { buildEeIfPresent } from "./build-ee.mjs";
import { apiBuildOptions, repoRoot } from "./esbuild-options.mjs";

// Dev watch mode : même pipeline SWC que esbuild.mjs (decoratorMetadata) + restart auto via node:child_process.
// Usage : node apps/api/esbuild.dev.mjs
// Requiert : infra docker en cours (postgres:5433 minio)
// Env : .env.local (priorité) puis .env — shell > .env.local > .env

const here = dirname(fileURLToPath(import.meta.url));

function loadEnvFile(path) {
  try {
    const lines = readFileSync(path, "utf8").split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
        val = val.slice(1, -1);
      if (!(key in process.env)) process.env[key] = val;
    }
  } catch {
    // Fichier .env absent : rien à charger.
  }
}

// .env.local chargé en premier → ses valeurs gagnent sur .env
loadEnvFile(resolve(repoRoot, ".env.local"));
loadEnvFile(resolve(repoRoot, ".env"));
const outDir = resolve(here, "dist");

let nodeProc = null;
let restarting = false;

function startNode() {
  if (nodeProc) {
    nodeProc.kill();
    nodeProc = null;
  }
  nodeProc = spawn("node", [resolve(outDir, "main.js")], {
    stdio: "inherit",
    env: process.env,
  });
  nodeProc.on("exit", (code) => {
    if (!restarting && code !== null) {
      console.error(`[dev] api exited (${code})`);
    }
  });
}

// Options de production (alias, plugin SWC, banner, externes) : le dev ne les duplique plus.
const ctx = await context({
  ...apiBuildOptions,
  entryPoints: [resolve(here, "src/main.ts")],
  outfile: resolve(outDir, "main.js"),
});

// Catalogues i18n (fr/, en/) à côté du bundle : nestjs-i18n les lit au runtime depuis le dossier du bundle.
await copyI18nCatalogues(outDir);
// ee.js est construit une seule fois au démarrage, avec les options de production : le watcher ne couvre que src/main.ts.
// Une modification dans ee/ demande donc de relancer le script de dev.
await buildEeIfPresent({ build, options: apiBuildOptions, repoRoot, outDir });
await ctx.watch();

let debounce = null;
watch(resolve(outDir, "main.js"), () => {
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    restarting = true;
    console.log("[dev] rebuilt → restart api");
    startNode();
    restarting = false;
  }, 100);
});

// Premier build terminé avant que watch déclenche : lancer manuellement au démarrage.
// esbuild watch déclenche un build initial — on attend 2s pour laisser le temps au premier build.
setTimeout(startNode, 2000);

process.on("SIGINT", () => {
  if (nodeProc) nodeProc.kill();
  ctx.dispose();
  process.exit(0);
});
