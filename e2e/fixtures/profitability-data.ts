import { type APIRequestContext, type APIResponse } from "@playwright/test";
import { apiAs, createDraft, issueInvoice, type Role } from "./composition-data";

// Données propres aux UAT du plan 01-19 (rentabilité et exports). Les projets, saisies et factures réutilisent les
// fixtures du plan 01-17 ; ce fichier ajoute les lectures de l'API de rentabilité (pour comparer l'UI au serveur) et
// l'écriture du profil membre. Tout passe par l'API HTTP réelle avec le storageState du rôle.

const MAX_ERROR_BODY = 300;
const HTTP_OK_MIN = 200;
const HTTP_OK_MAX = 299;
const DEFAULT_CAPACITY_HOURS = 35;

export interface RevenuePoint {
  month: string;
  invoiced: string;
  collected: string;
  partial: boolean;
}

export interface Revenue {
  hasActivity: boolean;
  totals: { invoiced: string; collected: string };
  points: RevenuePoint[];
}

export interface ProjectProfitability {
  projectId: string;
  title: string;
  budgeted: string | null;
  minutes: number;
  uncostedMinutes: number;
  cost: string | null;
  timeValue: string;
  invoiced: string;
  marginPlanned: string | null;
  marginPlannedPct: string | null;
  marginRealized: string | null;
  marginRealizedPct: string | null;
}

export interface MemberOccupancy {
  userId: string;
  name: string;
  weeklyCapacityHours: string;
  costRate: string | null;
}

export { apiAs, type Role };

async function ok<T>(res: APIResponse, what: string): Promise<T> {
  if (res.status() < HTTP_OK_MIN || res.status() > HTTP_OK_MAX) {
    const detail = (await res.text().catch(() => "")).slice(0, MAX_ERROR_BODY);
    throw new Error(`UAT 01-19 : ${what} a répondu ${res.status()} ${detail}`);
  }
  return (await res.json().catch(() => ({}))) as T;
}

export async function getRevenue(api: APIRequestContext, from: string, to: string): Promise<Revenue> {
  return ok<Revenue>(await api.get(`/api/profitability/revenue?from=${from}&to=${to}`), "CA mensuel");
}

export async function getProjectProfitability(api: APIRequestContext, projectId: string): Promise<ProjectProfitability> {
  return ok<ProjectProfitability>(await api.get(`/api/profitability/projects/${projectId}`), "rentabilité du projet");
}

export async function getMembers(api: APIRequestContext, from: string, to: string): Promise<MemberOccupancy[]> {
  const body = await ok<{ members: MemberOccupancy[] }>(
    await api.get(`/api/profitability/occupancy?from=${from}&to=${to}`),
    "occupation de l'équipe",
  );
  return body.members;
}

/** Remplace le profil d'un membre (PUT complet : capacité + coût, `null` efface le coût). */
export async function putMemberProfile(
  owner: APIRequestContext,
  userId: string,
  profile: { weeklyCapacityHours?: number; costRate: number | null },
): Promise<void> {
  await ok(
    await owner.put(`/api/profitability/members/${userId}`, {
      data: { weeklyCapacityHours: profile.weeklyCapacityHours ?? DEFAULT_CAPACITY_HOURS, costRate: profile.costRate },
    }),
    "profil membre",
  );
}

/** Saisie créée par `author` puis soumise par lui et approuvée par l'owner (coût figé à la création si le profil en a un). */
export async function addTimeBy(
  author: APIRequestContext,
  owner: APIRequestContext,
  projectId: string,
  entries: { date: string; minutes: number; description: string }[],
): Promise<void> {
  for (const entry of entries) {
    const created = await ok<{ id: string }>(
      await author.post("/api/time-entries", {
        data: { projectId, date: entry.date, durationMinutes: entry.minutes, description: entry.description, billable: true },
      }),
      "saisie de temps",
    );
    await ok(await author.patch(`/api/time-entries/${created.id}/submit`), "soumission");
    await ok(await owner.patch(`/api/time-entries/${created.id}/approve`), "approbation");
  }
}

/** Facture le budget du projet (brouillon puis émission) : le projet a alors un « facturé » sans saisie de temps. */
export async function invoiceBudget(owner: APIRequestContext, projectId: string): Promise<{ id: string; number: string | null }> {
  const draft = await createDraft(owner, { projectId, budgetLines: true });
  return issueInvoice(owner, draft.id);
}
