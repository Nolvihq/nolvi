import type { APIRequestContext } from "@playwright/test";
import { seed } from "./harness";

// Données de la recette Banque (phase 5) : factures émises par l'API réelle, relevé CSV construit à partir d'elles.
// Montants distincts à dessein : aucun crédit ne doit tomber par hasard sur le total d'une autre facture ouverte
// (les factures du seed font toutes 120,00 TTC). Données factices uniquement.

const VAT_RATE = 0.2;
const PAST_DUE = "2020-06-01T00:00:00.000Z";
const FUTURE_DUE = "2035-01-01T00:00:00.000Z";
const CENTS = 100;

export interface BankInvoice {
  id: string;
  number: string;
  /** Total TTC en euros, ex. 300 pour 250 HT à 20 %. */
  ttc: number;
}

export interface BankInvoiceState {
  status: string;
  paymentMethod: string | null;
}

/** Émet une facture d'une ligne (quantité 1) pour le client du seed ; `overdue` pose une échéance passée. */
export async function issueBankInvoice(
  request: APIRequestContext,
  description: string,
  unitPriceHt: number,
  overdue = false,
): Promise<BankInvoice> {
  const draftRes = await request.post("/api/invoices", {
    data: {
      clientOrgId: seed().clientOrgId,
      dueDate: overdue ? PAST_DUE : FUTURE_DUE,
      freeLines: [
        { sourceType: "FREE", description, quantity: "1", unitPrice: String(unitPriceHt), vatRate: VAT_RATE, position: 0 },
      ],
    },
  });
  if (!draftRes.ok()) throw new Error(`Brouillon refusé (${draftRes.status()})`);
  const draft = (await draftRes.json()) as { id: string };
  const issuedRes = await request.post(`/api/invoices/${draft.id}/issue`);
  if (!issuedRes.ok()) throw new Error(`Émission refusée (${issuedRes.status()})`);
  const issued = (await issuedRes.json()) as { id: string; invoiceNumber: string | null };
  if (!issued.invoiceNumber) throw new Error("Facture émise sans numéro");
  return { id: issued.id, number: issued.invoiceNumber, ttc: Math.round(unitPriceHt * (1 + VAT_RATE) * CENTS) / CENTS };
}

/** État de la facture lu à l'API (jamais déduit de l'écran). */
export async function invoiceState(request: APIRequestContext, invoiceId: string): Promise<BankInvoiceState> {
  const res = await request.get(`/api/invoices/${invoiceId}`);
  if (!res.ok()) throw new Error(`Lecture facture refusée (${res.status()})`);
  const body = (await res.json()) as { status: string; paymentMethod: string | null };
  return { status: body.status, paymentMethod: body.paymentMethod };
}

/** Jour courant à Paris, `YYYY-MM-DD` : un crédit ne peut pas précéder l'émission de sa facture. */
export function todayParis(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
}

export interface StatementRow {
  payer: string;
  label: string;
  /** Montant signé : négatif = débit (ignoré par l'import). */
  amount: number;
}

/** Relevé CSV (virgule, dates ISO, colonnes reconnues par le dictionnaire d'alias de @nolvi/banking). */
export function statementCsv(rows: readonly StatementRow[], valueDay = todayParis()): Buffer {
  const lines = ["Value Date,Partner Name,Description,Amount,Currency"];
  for (const row of rows) lines.push(`${valueDay},${row.payer},${row.label},${row.amount.toFixed(2)},EUR`);
  return Buffer.from(`${lines.join("\n")}\n`, "utf8");
}
