import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bootTestApp } from "../apps/api/src/test-app";
import { seedUat, UAT_SIREN, type UatSeed } from "./fixtures/seed";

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
const UAT_AI_API_KEY = "sk-ant-api03-uat-not-a-real-key";
const UAT_AI_MODEL = "claude-uat-test";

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
const PAYMENT_STATUSES = ["PENDING", "PAID"] as const;

// Acompte encaissé sans réseau Stripe (plan 03-14) : même chemin que le webhook payment_intent.succeeded, qui passe le
// Payment PAID (paidAt) puis appelle ensureForPaymentIntent. Route du harnais seule, jamais importée par apps/api (T-3-40).
async function payDeposit(app: TestApp, body: Record<string, unknown>): Promise<{ paymentId: string; invoiceId: string | null } | null> {
  const projectId = typeof body.projectId === "string" ? body.projectId : null;
  const amountCents = body.amountCents;
  if (!projectId || typeof amountCents !== "number" || !Number.isInteger(amountCents) || amountCents <= 0) return null;
  const project = await app.basePrisma.project.findFirst({ where: { id: projectId } });
  if (!project) return null;
  // Budget illisible (G-03-10) : une quantité non numérique fait échouer le calcul, l'acompte part en brouillon de repli.
  if (body.unreadableBudget === true) {
    const snapshot = (project.budgetSnapshot ?? {}) as { lines?: Record<string, unknown>[] };
    const lines = (snapshot.lines ?? []).map((line) => ({ ...line, qty: "illisible" }));
    await app.basePrisma.project.update({ where: { id: projectId }, data: { budgetSnapshot: { ...snapshot, lines } } });
  }
  const stripePaymentIntentId = `pi_uat_dep_${randomUUID()}`;
  const pending = await app.basePrisma.payment.create({
    data: { orgId: project.orgId, projectId, stripePaymentIntentId, kind: "DEPOSIT", status: "PENDING", amountCents },
  });
  await app.basePrisma.payment.update({ where: { id: pending.id }, data: { status: "PAID", paidAt: new Date() } });
  // Import dynamique : le service importe @kessel/db, qui lit DATABASE_URL à la construction (posée par bootTestApp).
  const { DepositInvoiceService } = await import("../apps/api/src/invoices/deposit-invoice.service");
  await app._nestApp.get(DepositInvoiceService, { strict: false }).ensureForPaymentIntent(stripePaymentIntentId);
  const invoice = await app.basePrisma.invoice.findUnique({ where: { depositPaymentId: pending.id }, select: { id: true } });
  return { paymentId: pending.id, invoiceId: invoice?.id ?? null };
}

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
    const deposit = raw as { kind?: string; amountCents?: number; status?: string };
    const kind = DEPOSIT_KINDS.find((k) => k === deposit.kind);
    const status = PAYMENT_STATUSES.find((s) => s === deposit.status) ?? "PAID";
    if (!kind || !Number.isInteger(deposit.amountCents)) continue;
    // Acomptes v1.1 encaissés avant la bascule : paidAt posé, jamais de facture d'acompte rétroactive (C-03).
    const collected = status === "PAID" ? { paidAt: new Date(), legacyUninvoiced: true } : {};
    await app.basePrisma.payment.create({
      data: {
        orgId: project.orgId,
        projectId: project.id,
        stripePaymentIntentId: `pi_uat_${project.id}_${index}`,
        kind,
        status,
        amountCents: deposit.amountCents as number,
        ...collected,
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
  if (route === "POST /time/pay-deposit") {
    const paid = await payDeposit(app, await readJson(req));
    return paid ? reply(res, HTTP_OK, paid) : reply(res, HTTP_NOT_FOUND, { error: "projet introuvable ou montant invalide" });
  }
  if (route === "POST /data/link-project") {
    const projectId = await linkProject(app, await readJson(req));
    return projectId ? reply(res, HTTP_OK, { projectId }) : reply(res, HTTP_NOT_FOUND, { error: "projet introuvable" });
  }
  if (route === "POST /einvoicing/pa-event") {
    const pushed = await pushPaEvent(app, await readJson(req));
    return pushed ? reply(res, HTTP_OK, pushed) : reply(res, HTTP_BAD_REQUEST, { error: "paInvoiceId et code requis" });
  }
  if (route === "POST /einvoicing/pa-invoice") {
    const body = await readJson(req);
    const invoiceId = typeof body.invoiceId === "string" ? body.invoiceId : "";
    const row = await app.basePrisma.invoiceTransmission.findUnique({ where: { invoiceId }, select: { paInvoiceId: true } });
    return reply(res, row ? HTTP_OK : HTTP_NOT_FOUND, { paInvoiceId: row?.paInvoiceId ?? null });
  }
  if (route === "POST /einvoicing/run-job") {
    const ran = await runEInvoicingJob(app, await readJson(req));
    return ran ? reply(res, HTTP_OK, { ran }) : reply(res, HTTP_BAD_REQUEST, { error: "job inconnu" });
  }
  return reply(res, HTTP_NOT_FOUND, { error: "route inconnue" });
}

// UAT phase 07 v1.3 : la fausse PA (FakePaAdapter du DI) reçoit des événements scriptés, et les crons arrêtés de la
// facturation électronique se déclenchent à la demande. Identifiants d'événement croissants : le relevé lit au-delà
// du curseur de la connexion.
let nextPaEventId = 1;
const LIFECYCLE_CODE = /^2\d{2}$/;

async function pushPaEvent(app: TestApp, body: Record<string, unknown>): Promise<{ paEventId: string } | null> {
  const paInvoiceId = typeof body.paInvoiceId === "string" ? body.paInvoiceId : null;
  const code = typeof body.code === "string" ? body.code : null;
  if (!paInvoiceId || !code) return null;
  const { PA_PORT } = await import("@kessel/einvoicing");
  const pa = app._nestApp.get(PA_PORT);
  const paEventId = String(nextPaEventId++);
  const isLifecycle = LIFECYCLE_CODE.test(code);
  pa.push({
    paEventId,
    paInvoiceId,
    occurredAt: new Date().toISOString(),
    kind: isLifecycle ? "LIFECYCLE" : "OTHER",
    lifecycleCode: isLifecycle ? code : null,
    rawCode: isLifecycle ? `fr:${code}` : code,
    reason: typeof body.reason === "string" ? body.reason : null,
  });
  return { paEventId };
}

async function runEInvoicingJob(app: TestApp, body: Record<string, unknown>): Promise<string | null> {
  const jobs: Record<string, () => Promise<{ run: () => Promise<void> }>> = {
    dispatch: async () => app._nestApp.get((await import("../apps/api/src/einvoicing/transmission-dispatch.job")).TransmissionDispatchJob),
    poll: async () => app._nestApp.get((await import("../apps/api/src/einvoicing/transmission-poll.job")).TransmissionPollJob),
    collection: async () => app._nestApp.get((await import("../apps/api/src/einvoicing/collection-dispatch.job")).CollectionDispatchJob),
  };
  const name = typeof body.job === "string" ? body.job : "";
  const resolve = jobs[name];
  if (!resolve) return null;
  await (await resolve()).run();
  return name;
}

async function main(): Promise<void> {
  // Fournisseur, modèle et clé IA factices : l'instance se déclare « IA configurée » (réglage IA & quotas actif) sans qu'aucun appel
  // au fournisseur ne parte dans les UAT (le parcours ne fait que couper l'IA).
  // Fausse PA au SIREN du seed : la connexion de bac à sable de l'UAT 07 passe le contrôle SIREN_MISMATCH.
  const { FakePaAdapter } = await import("@kessel/einvoicing");
  const paPort = new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: UAT_SIREN } });
  const app = await bootTestApp({
    port: API_PORT,
    paPort,
    publicOrigin: WEB_ORIGIN,
    disableThrottle: true,
    // Trousseau jetable tiré à chaque démarrage : la connexion à la fausse PA (UAT 07) chiffre ses identifiants factices.
    env: {
      AI_PROVIDER: "anthropic",
      KESSEL_AI_MODEL: UAT_AI_MODEL,
      ANTHROPIC_API_KEY: UAT_AI_API_KEY,
      EINVOICE_CREDENTIALS_KEYS: `uat:${randomBytes(32).toString("hex")}`,
    },
  });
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
