import { request, type APIRequestContext, type APIResponse } from "@playwright/test";
import { storageStatePath } from "./harness";

// Données propres aux UAT du plan 01-18 (timer et grille hebdomadaire). Tout passe par l'API HTTP réelle avec le
// storageState du rôle (proxy Vite), comme un navigateur. Aucune route de données n'est ajoutée au harness.

const WEB_ORIGIN = "http://localhost:5173";
const MAX_ERROR_BODY = 300;
const HTTP_OK_MIN = 200;
const HTTP_OK_MAX = 299;

export type TimeRole = "owner" | "member" | "viewer";

export interface TimeEntryRow {
  id: string;
  projectId: string;
  projectTitle: string;
  userId: string;
  date: string;
  durationMinutes: number;
  description: string | null;
  billable: boolean;
  status: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED";
  invoicedAt: string | null;
  invoiceStatus: string | null;
}

export interface TimerSnapshot {
  state: "RUNNING" | "PAUSED";
  projectId: string;
  projectTitle: string;
  elapsedSeconds: number;
}

export async function timeApi(role: TimeRole): Promise<APIRequestContext> {
  return request.newContext({
    baseURL: WEB_ORIGIN,
    storageState: storageStatePath(role),
    extraHTTPHeaders: { origin: WEB_ORIGIN },
  });
}

async function ok<T>(res: APIResponse, what: string): Promise<T> {
  if (res.status() < HTTP_OK_MIN || res.status() > HTTP_OK_MAX) {
    const detail = (await res.text().catch(() => "")).slice(0, MAX_ERROR_BODY);
    throw new Error(`UAT 01-18 : ${what} a répondu ${res.status()} ${detail}`);
  }
  return (await res.json().catch(() => ({}))) as T;
}

export interface NewEntry {
  projectId: string;
  date: string;
  minutes: number;
  description?: string;
  billable?: boolean;
}

export async function createEntry(api: APIRequestContext, entry: NewEntry): Promise<string> {
  const created = await ok<{ id: string }>(
    await api.post("/api/time-entries", {
      data: {
        projectId: entry.projectId,
        date: entry.date,
        durationMinutes: entry.minutes,
        description: entry.description,
        billable: entry.billable ?? true,
      },
    }),
    "saisie de temps",
  );
  return created.id;
}

export async function submitEntry(api: APIRequestContext, id: string): Promise<void> {
  await ok(await api.patch(`/api/time-entries/${id}/submit`), "soumission");
}

export async function listEntries(api: APIRequestContext, from: string, to: string, userId?: string): Promise<TimeEntryRow[]> {
  const query = new URLSearchParams({ from, to });
  if (userId !== undefined) query.set("userId", userId);
  return ok<TimeEntryRow[]>(await api.get(`/api/time-entries?${query.toString()}`), "liste des saisies");
}

export async function currentTimer(api: APIRequestContext): Promise<TimerSnapshot | null> {
  const body = await ok<{ timer: TimerSnapshot | null }>(await api.get("/api/timer/current"), "chrono courant");
  return body.timer;
}

export async function startTimerApi(api: APIRequestContext, projectId: string): Promise<void> {
  await ok(await api.post("/api/timer/start", { data: { projectId } }), "démarrage du chrono");
}

/** Arrête un éventuel chrono en cours (nettoyage entre scénarios : un seul chrono par utilisateur). */
export async function stopTimerIfAny(api: APIRequestContext): Promise<void> {
  const timer = await currentTimer(api);
  if (timer === null) return;
  await ok(await api.post("/api/timer/stop"), "arrêt du chrono");
}

/** Brouillon de proposition (page éditeur, shell large) : renvoie son id. */
export async function createProposalDraft(api: APIRequestContext, title: string): Promise<string> {
  const contact = await ok<{ id: string }>(
    await api.post("/api/contacts", { data: { name: `Contact ${title}`, email: `p-${Date.now().toString(36)}@client-uat.test` } }),
    "contact",
  );
  const deal = await ok<{ id: string }>(
    await api.post("/api/deals", { data: { title: `Deal ${title}`, contactId: contact.id, status: "LEAD" } }),
    "deal",
  );
  const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] };
  const proposal = await ok<{ id: string }>(
    await api.post("/api/proposals", { data: { dealId: deal.id, title, bodyJson: doc } }),
    "proposition",
  );
  return proposal.id;
}
