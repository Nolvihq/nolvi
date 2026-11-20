import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { UatSeed } from "./seed";

// Client typé du serveur d'inspection du harness (127.0.0.1:3999, voir e2e/serve-test-app.ts) et accès au seed.

export const INSPECT_URL = "http://127.0.0.1:3999";
// Playwright charge ces fichiers en CommonJS : __dirname, pas import.meta.
const here = __dirname;
export const AUTH_DIR = resolve(here, "../.auth");
export const SEED_FILE = resolve(AUTH_DIR, "seed.json");

export interface CapturedMail {
  to: string;
  subject: string;
  kind: "test" | "invoice" | "reminder" | "portal-access" | "deposit-draft-alert";
  resourceId: string | null;
  text: string;
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${INSPECT_URL}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`harness ${method} ${path} -> ${res.status}`);
  return (await res.json()) as T;
}

export const mails = (): Promise<CapturedMail[]> => call("GET", "/mails");
export const resetMails = (): Promise<unknown> => call("POST", "/mails/reset");
export const setMailerConfigured = (configured: boolean): Promise<unknown> =>
  call("POST", "/mailer/configured", { configured });
/** Passe `tokenExpiresAt` du lien de paiement actif de la facture dans le passé. */
export const expirePayLink = (invoiceId: string): Promise<unknown> => call("POST", "/time/expire-pay-link", { invoiceId });

/** Encaisse un acompte par le chemin du webhook (Payment PAID puis facture d'acompte). `invoiceId` null sans facture créée. */
export const payDeposit = (
  projectId: string,
  amountCents: number,
  unreadableBudget = false,
): Promise<{ paymentId: string; invoiceId: string | null }> =>
  call("POST", "/time/pay-deposit", { projectId, amountCents, unreadableBudget });

export function seed(): UatSeed {
  return JSON.parse(readFileSync(SEED_FILE, "utf8")) as UatSeed;
}

export function storageStatePath(role: "owner" | "member" | "viewer"): string {
  return resolve(AUTH_DIR, `${role}.json`);
}
