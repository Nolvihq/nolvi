import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bootTestApp } from "../apps/api/src/test-app";
import { seedUat, type UatSeed } from "./fixtures/seed";

// Processus harness UAT (D-14) : l'API réelle sur Postgres Testcontainers (migrate deploy), Stripe / MinIO / mailer
// factices, sur le port 3000 (cible du proxy Vite). Construit par e2e/build-harness.mjs (bundle SWC) et lancé par
// global-setup. Un petit serveur d'inspection, lié à 127.0.0.1 uniquement et HORS application Nest, permet aux
// specs de lire le faux mailer et de forcer l'état (SMTP absent, lien expiré). Jamais présent dans l'image de prod.

const API_PORT = 3000;
const INSPECT_HOST = "127.0.0.1";
const INSPECT_PORT = 3999;
const WEB_ORIGIN = "http://localhost:5173";
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const MAX_BODY_BYTES = 10_000;

const here = dirname(fileURLToPath(import.meta.url));
const SEED_FILE = resolve(here, ".auth/seed.json");

type TestApp = Awaited<ReturnType<typeof bootTestApp>>;

function reply(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error("corps trop volumineux");
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw === "" ? {} : (JSON.parse(raw) as Record<string, unknown>);
}

function mailsView(app: TestApp) {
  return app.fakeMailer.sent.map((m) => ({
    to: m.to,
    subject: m.subject,
    kind: m.meta.kind,
    resourceId: m.meta.resourceId ?? null,
    text: m.text,
  }));
}

async function expirePayLink(app: TestApp, body: Record<string, unknown>): Promise<number> {
  const invoiceId = typeof body.invoiceId === "string" ? body.invoiceId : null;
  const paymentId = typeof body.paymentId === "string" ? body.paymentId : null;
  if (!invoiceId && !paymentId) return 0;
  const result = await app.basePrisma.payment.updateMany({
    where: { ...(invoiceId ? { invoiceId } : { id: paymentId as string }), tokenRevokedAt: null },
    data: { tokenExpiresAt: new Date(Date.now() - 60_000) },
  });
  return result.count;
}

const DEPOSIT_KINDS = ["DEPOSIT", "BALANCE"] as const;

// Données hors API pour les UAT de composition (plan 01-17) : rattache le projet issu d'une proposition signée à un
// client (le lien deal -> client n'a pas de route) et pose des acomptes Stripe v1.1 encaissés (aucune route non plus).
async function linkProject(app: TestApp, body: Record<string, unknown>): Promise<string | null> {
  const proposalId = typeof body.proposalId === "string" ? body.proposalId : null;
  const clientOrgId = typeof body.clientOrgId === "string" ? body.clientOrgId : null;
  if (!proposalId || !clientOrgId) return null;
  const project = await app.basePrisma.project.findFirst({ where: { proposalId } });
  if (!project) return null;
  await app.basePrisma.deal.update({ where: { id: project.dealId }, data: { clientOrgId } });
  const deposits = Array.isArray(body.deposits) ? (body.deposits as unknown[]) : [];
  for (const [index, raw] of deposits.entries()) {
    const deposit = raw as { kind?: string; amountCents?: number };
    const kind = DEPOSIT_KINDS.find((k) => k === deposit.kind);
    if (!kind || !Number.isInteger(deposit.amountCents)) continue;
    await app.basePrisma.payment.create({
      data: {
        orgId: project.orgId,
        projectId: project.id,
        stripePaymentIntentId: `pi_uat_${project.id}_${index}`,
        kind,
        status: "PAID",
        amountCents: deposit.amountCents as number,
      },
    });
  }
  return project.id;
}

async function handle(app: TestApp, seed: UatSeed, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const route = `${req.method} ${req.url}`;
  if (route === "GET /health") return reply(res, HTTP_OK, { ok: true });
  if (route === "GET /seed") return reply(res, HTTP_OK, seed);
  if (route === "GET /mails") return reply(res, HTTP_OK, mailsView(app));
  if (route === "POST /mails/reset") {
    app.fakeMailer.reset();
    return reply(res, HTTP_OK, { ok: true });
  }
  if (route === "POST /mailer/configured") {
    const body = await readJson(req);
    if (typeof body.configured !== "boolean") return reply(res, HTTP_BAD_REQUEST, { error: "configured booléen requis" });
    app.fakeMailer.configured = body.configured;
    return reply(res, HTTP_OK, { configured: body.configured });
  }
  if (route === "POST /time/expire-pay-link") {
    const count = await expirePayLink(app, await readJson(req));
    return reply(res, count > 0 ? HTTP_OK : HTTP_NOT_FOUND, { expired: count });
  }
  if (route === "POST /data/link-project") {
    const projectId = await linkProject(app, await readJson(req));
    return projectId ? reply(res, HTTP_OK, { projectId }) : reply(res, HTTP_NOT_FOUND, { error: "projet introuvable" });
  }
  return reply(res, HTTP_NOT_FOUND, { error: "route inconnue" });
}

async function main(): Promise<void> {
  const app = await bootTestApp({ port: API_PORT, publicOrigin: WEB_ORIGIN, disableThrottle: true });
  const seed = await seedUat(app);

  mkdirSync(dirname(SEED_FILE), { recursive: true });
  writeFileSync(SEED_FILE, JSON.stringify(seed, null, 2));

  const inspector = createServer((req, res) => {
    handle(app, seed, req, res).catch((error: unknown) => {
      console.error("[harness] erreur d'inspection", error instanceof Error ? error.message : error);
      reply(res, HTTP_BAD_REQUEST, { error: "requête invalide" });
    });
  });
  await new Promise<void>((ready) => inspector.listen(INSPECT_PORT, INSPECT_HOST, ready));

  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    inspector.close();
    try {
      await app.stop();
    } catch (error) {
      console.error("[harness] arrêt incomplet", error instanceof Error ? error.message : error);
    }
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
  // Canal d'arrêt portable (Windows ne délivre pas SIGTERM à un processus enfant) : fermeture de stdin par le parent.
  process.stdin.on("end", () => void shutdown());
  process.stdin.resume();

  console.log("READY");
}

main().catch((error: unknown) => {
  console.error("[harness] échec du démarrage", error instanceof Error ? error.stack : error);
  process.exit(1);
});
