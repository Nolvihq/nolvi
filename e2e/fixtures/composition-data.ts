import { request, type APIRequestContext, type APIResponse } from "@playwright/test";
import type { AvailableDepositDto, DepositRef } from "@nolvi/shared";
import { INSPECT_URL, seed, storageStatePath } from "./harness";

// Données propres aux UAT du plan 01-17 (composition, paiement manuel, réglages, temps). Tout passe par l'API
// HTTP réelle, via le proxy Vite et le storageState du rôle, comme un navigateur. Seuls le rattachement
// projet -> client et les acomptes Stripe v1.1 (aucune route) passent par le serveur d'inspection du harness.

const WEB_ORIGIN = "http://localhost:5173";
const MAX_ERROR_BODY = 300;
const HTTP_OK_MIN = 200;
const HTTP_OK_MAX = 299;

export type Role = "owner" | "member" | "viewer";

export interface OrgSettings {
  vatRegime: string | null;
  vatNumber: string | null;
  defaultVatRate: string;
  siret: string | null;
  vatOnDebits: boolean;
  defaultOperationCategory: string;
  routingAddress: string | null;
  legalStreet: string | null;
  legalPostalCode: string | null;
  legalCity: string | null;
  legalCountry: string | null;
}

export interface ProjectRef {
  id: string;
  title: string;
}

export interface TimeSeed {
  date: string;
  minutes: number;
  description: string;
  /** Facturable par défaut. */
  billable?: boolean;
}

export interface InvoiceRef {
  id: string;
  number: string | null;
}

export async function apiAs(role: Role): Promise<APIRequestContext> {
  return request.newContext({
    baseURL: WEB_ORIGIN,
    storageState: storageStatePath(role),
    extraHTTPHeaders: { origin: WEB_ORIGIN },
  });
}

async function ok<T>(res: APIResponse, what: string): Promise<T> {
  if (res.status() < HTTP_OK_MIN || res.status() > HTTP_OK_MAX) {
    const detail = (await res.text().catch(() => "")).slice(0, MAX_ERROR_BODY);
    throw new Error(`UAT 01-17 : ${what} a répondu ${res.status()} ${detail}`);
  }
  return (await res.json().catch(() => ({}))) as T;
}

export async function getSettings(api: APIRequestContext): Promise<OrgSettings> {
  return ok<OrgSettings>(await api.get("/api/orgs/me/settings"), "lecture des réglages");
}

export async function patchSettings(api: APIRequestContext, body: Record<string, unknown>): Promise<OrgSettings> {
  return ok<OrgSettings>(await api.patch("/api/orgs/me/settings", { data: body }), "mise à jour des réglages");
}

/**
 * Remet les réglages TVA / identité légale à l'état relevé avant le scénario (les specs partagent une même org).
 * Deux PATCH : le régime d'abord (hors NORMAL, le serveur remet vatOnDebits à false), puis l'option débits
 * (refusée en 400 hors NORMAL).
 */
export async function restoreSettings(api: APIRequestContext, before: OrgSettings): Promise<void> {
  await patchSettings(api, {
    vatRegime: before.vatRegime ?? "FRANCHISE",
    defaultVatRate: Number(before.defaultVatRate),
    siret: before.siret ?? undefined,
    defaultOperationCategory: before.defaultOperationCategory,
    routingAddress: before.routingAddress ?? "",
    legalStreet: before.legalStreet ?? undefined,
    legalPostalCode: before.legalPostalCode ?? undefined,
    legalCity: before.legalCity ?? undefined,
    legalCountry: before.legalCountry ?? undefined,
  });
  await patchSettings(api, { vatOnDebits: before.vatOnDebits });
}

let counter = 0;
const nextId = (): string => `${Date.now().toString(36)}${(counter++).toString(36)}`;

interface ProjectOptions {
  title: string;
  budgetUnitPrice: number;
  /** Taux horaire fixé avant toute saisie ; absent = taux non défini (0 €). */
  hourlyRate?: string;
  /** Acomptes / soldes Stripe v1.1 déjà encaissés (centimes, TTC) ; `status` PENDING pour un paiement non encaissé. */
  deposits?: { kind: "DEPOSIT" | "BALANCE"; amountCents: number; status?: "PENDING" | "PAID" }[];
  /** Client du deal ; par défaut le client du seed (légalement complet). */
  clientOrgId?: string;
}

/** Proposition signée -> projet rattaché au client du seed, avec budget d'une ligne. */
export async function createProject(owner: APIRequestContext, options: ProjectOptions): Promise<ProjectRef> {
  const data = seed();
  const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] };
  const contact = await ok<{ id: string }>(
    await owner.post("/api/contacts", { data: { name: `Contact ${options.title}`, email: `c-${nextId()}@client-uat.test` } }),
    "contact",
  );
  const deal = await ok<{ id: string }>(
    await owner.post("/api/deals", { data: { title: `Deal ${options.title}`, contactId: contact.id, status: "LEAD" } }),
    "deal",
  );
  const proposal = await ok<{ id: string }>(
    await owner.post("/api/proposals", { data: { dealId: deal.id, title: options.title, bodyJson: doc } }),
    "proposition",
  );
  await ok(
    await owner.post(`/api/proposals/${proposal.id}/lines`, {
      data: { description: "Conception", quantity: 1, unitPrice: options.budgetUnitPrice, position: 0 },
    }),
    "ligne de proposition",
  );
  const sent = await ok<{ token: string }>(await owner.post(`/api/proposals/${proposal.id}/send`), "envoi de la proposition");
  const signer = await request.newContext({ baseURL: WEB_ORIGIN });
  try {
    const { contentHash } = await ok<{ contentHash: string }>(
      await signer.get(`/api/public/proposals/${sent.token}`),
      "lecture du lien public",
    );
    await ok(
      await signer.post(`/api/public/proposals/${sent.token}/sign`, {
        data: { signerName: "Bob", signerEmail: "bob@client-uat.test", consent: true, contentHash },
      }),
      "signature",
    );
  } finally {
    await signer.dispose();
  }

  const link = await fetch(`${INSPECT_URL}/data/link-project`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ proposalId: proposal.id, clientOrgId: options.clientOrgId ?? data.clientOrgId, deposits: options.deposits ?? [] }),
  });
  if (!link.ok) throw new Error(`UAT 01-17 : rattachement du projet a répondu ${link.status}`);
  const { projectId } = (await link.json()) as { projectId: string };

  if (options.hourlyRate !== undefined) {
    await ok(
      await owner.patch(`/api/projects/${projectId}/hourly-rate`, { data: { hourlyRate: options.hourlyRate } }),
      "taux horaire",
    );
  }
  return { id: projectId, title: options.title };
}

/** Saisies créées par l'owner puis soumises et approuvées (taux figé à la création). Renvoie les ids. */
export async function addApprovedTime(owner: APIRequestContext, projectId: string, entries: TimeSeed[]): Promise<string[]> {
  const ids: string[] = [];
  for (const entry of entries) {
    const created = await ok<{ id: string }>(
      await owner.post("/api/time-entries", {
        data: {
          projectId,
          date: entry.date,
          durationMinutes: entry.minutes,
          description: entry.description,
          billable: entry.billable ?? true,
        },
      }),
      "saisie de temps",
    );
    await ok(await owner.patch(`/api/time-entries/${created.id}/submit`), "soumission");
    await ok(await owner.patch(`/api/time-entries/${created.id}/approve`), "approbation");
    ids.push(created.id);
  }
  return ids;
}

interface DraftOptions {
  /** Client du brouillon ; par défaut le client du seed (légalement complet). */
  clientOrgId?: string;
  projectId?: string;
  budgetLines?: boolean;
  timeEntryIds?: string[];
  /** Acomptes repris sur le brouillon (D-09) : sélection explicite, jamais implicite. */
  depositRefs?: DepositRef[];
  freeLines?: { description: string; quantity: string; unitPrice: string; vatRate: number }[];
}

export async function createDraft(owner: APIRequestContext, options: DraftOptions): Promise<InvoiceRef> {
  const data = seed();
  const freeLines = (options.freeLines ?? []).map((line, position) => ({ sourceType: "FREE", position, ...line }));
  const draft = await ok<{ id: string }>(
    await owner.post("/api/invoices", {
      data: {
        clientOrgId: options.clientOrgId ?? data.clientOrgId,
        projectId: options.projectId,
        budgetLines: options.budgetLines,
        timeEntryIds: options.timeEntryIds,
        depositRefs: options.depositRefs,
        freeLines,
      },
    }),
    "brouillon",
  );
  return { id: draft.id, number: null };
}

/** Acomptes proposables à la reprise sur une facture du projet (D-09), en lecture seule. */
export async function availableDeposits(owner: APIRequestContext, projectId: string): Promise<AvailableDepositDto[]> {
  return ok<AvailableDepositDto[]>(await owner.get(`/api/invoices/available-deposits?projectId=${projectId}`), "acomptes disponibles");
}

/** Références des acomptes disponibles du projet, prêtes pour `depositRefs`. */
export async function availableDepositRefs(owner: APIRequestContext, projectId: string): Promise<DepositRef[]> {
  return (await availableDeposits(owner, projectId)).map((deposit) => deposit.ref);
}

export async function issueInvoice(owner: APIRequestContext, invoiceId: string): Promise<InvoiceRef> {
  const issued = await ok<{ id: string; invoiceNumber: string | null }>(
    await owner.post(`/api/invoices/${invoiceId}/issue`),
    "émission",
  );
  return { id: issued.id, number: issued.invoiceNumber };
}

export async function createCreditNote(owner: APIRequestContext, invoiceId: string): Promise<void> {
  await ok(await owner.post(`/api/invoices/${invoiceId}/credit-note`), "avoir");
}

export function uniqueTitle(prefix: string): string {
  return `${prefix} ${nextId()}`;
}

/** Client sans SIREN ni adresse : la checklist légale d'émission le signale. */
export async function createClientOrg(owner: APIRequestContext, name: string): Promise<{ id: string; name: string }> {
  const created = await ok<{ id: string }>(await owner.post("/api/client-orgs", { data: { name } }), "client");
  return { id: created.id, name };
}
