import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { request, type FullConfig } from "@playwright/test";
import { AUTH_DIR, SEED_FILE, seed, storageStatePath } from "./fixtures/harness";

// Global setup UAT (D-14) : construit puis lance le harness (API réelle + Postgres Testcontainers), attend READY,
// et enregistre un storageState par rôle (sessions Better Auth via le proxy Vite, comme un navigateur).

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const READY_TIMEOUT_MS = 240_000;
const READY_MARKER = "READY";
const WEB_ORIGIN = "http://localhost:5173";
const STOP_TIMEOUT_MS = 90_000;
const WINDOWS_CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";

// Chrome pour le rendu PDF Puppeteer de l'API : variable existante, sinon Chrome installé en local (Windows).
function chromeEnv(): Record<string, string> {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return {};
  if (process.platform === "win32" && existsSync(WINDOWS_CHROME)) return { PUPPETEER_EXECUTABLE_PATH: WINDOWS_CHROME };
  return {};
}

let harness: ChildProcess | null = null;

async function startHarness(): Promise<ChildProcess> {
  execFileSync(process.execPath, [resolve(here, "build-harness.mjs")], { cwd: repoRoot, stdio: "inherit" });
  const bundle = resolve(repoRoot, "apps/api/dist/e2e/serve-test-app.mjs");
  const child = spawn(process.execPath, [bundle], {
    cwd: repoRoot,
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, ...chromeEnv(), NODE_ENV: "test" },
  });
  harness = child;
  mkdirSync(AUTH_DIR, { recursive: true });

  await new Promise<void>((ready, fail) => {
    const timer = setTimeout(() => fail(new Error("Harness UAT : READY non reçu à temps")), READY_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      process.stdout.write(`[harness] ${text}`);
      if (text.includes(READY_MARKER)) {
        clearTimeout(timer);
        ready();
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`Harness UAT arrêté avant READY (code ${code})`));
    });
  });
  return child;
}

async function saveStorageState(role: "owner" | "member" | "viewer"): Promise<void> {
  const data = seed();
  const user = data.users[role];
  const ctx = await request.newContext({ baseURL: WEB_ORIGIN, extraHTTPHeaders: { origin: WEB_ORIGIN } });
  try {
    const signIn = await ctx.post("/api/auth/sign-in/email", { data: { email: user.email, password: user.password } });
    if (!signIn.ok()) throw new Error(`Connexion ${role} refusée (${signIn.status()})`);
    const active = await ctx.post("/api/auth/organization/set-active", { data: { organizationId: data.orgId } });
    if (!active.ok()) throw new Error(`Organisation active ${role} refusée (${active.status()})`);
    await ctx.storageState({ path: storageStatePath(role) });
  } finally {
    await ctx.dispose();
  }
}

// Arrêt propre : la fermeture de stdin déclenche stop() dans le harness (app, pools, conteneur Postgres) ; kill si
// le processus ne sort pas à temps. Windows ne délivre pas SIGTERM proprement, d'où ce canal.
export async function stopHarness(): Promise<void> {
  const child = harness;
  harness = null;
  if (!child || child.exitCode !== null) return;
  const exited = new Promise<void>((done) => child.once("exit", () => done()));
  child.stdin?.end();
  const timedOut = await Promise.race([
    exited.then(() => false),
    new Promise<boolean>((t) => setTimeout(() => t(true), STOP_TIMEOUT_MS)),
  ]);
  if (timedOut) {
    if (process.platform === "win32" && child.pid) {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGKILL");
    }
  }
}

export default async function globalSetup(_config: FullConfig): Promise<void> {
  rmSync(AUTH_DIR, { recursive: true, force: true });
  try {
    await startHarness();
    if (!existsSync(SEED_FILE)) throw new Error("Harness UAT : seed.json absent");
    for (const role of ["owner", "member", "viewer"] as const) await saveStorageState(role);
  } catch (error) {
    await stopHarness();
    throw error;
  }
}
