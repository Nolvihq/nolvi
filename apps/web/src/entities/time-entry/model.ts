import {
  parseDuration,
  TIME_ENTRY_ERRORS,
  TIMER_ERRORS,
  TimeEntryStatus,
  validateMinutes,
  type TimeEntryViewDto,
  type WeekBounds,
} from "@kessel/shared";
import { i18n, toAppLanguage } from "@/shared/i18n";
import { ApiError } from "@/shared/api/client";
import { intlLocale } from "@/shared/lib/format";
import { DRAFT_INVOICE_BADGE, INVOICED_BADGE, TIME_ENTRY_STATUS_META } from "./status";

// Modèle de la grille hebdomadaire (couche `entities`) : regroupement en lignes projet/tâche, classification
// d'une cellule, décision de validation, libellés de semaine et exécution de lots.
//
// Fonctions PURES (aucun React) : `apps/web` n'a pas de banc DOM, toute la logique testable vit ici.
// Les durées sont des minutes entières ; la grille ne manipule aucun montant. Les jours sont toujours des
// chaînes `YYYY-MM-DD` (`entry.date.slice(0, 10)`) : jamais de parsing local d'une date calendaire.

export const DAYS_IN_WEEK = 7;
export const BATCH_CONCURRENCY = 5;

const YMD_LENGTH = 10;
const UTC = "UTC";

// Messages de durée : getters, le texte est résolu à la lecture dans la langue active (I18N-01).
export const DURATION_MESSAGES = {
  get invalid() {
    return i18n.t("time-entry:messages.duration_invalid");
  },
  get max() {
    return i18n.t("time-entry:messages.duration_max");
  },
  get min() {
    return i18n.t("time-entry:messages.duration_min");
  },
} as const;

// Référence française figée, lue par model.spec.ts : le texte affiché vient de time-entry:messages.refuse_description,
// résolu à l'appel dans commitCell (une constante de module resterait figée dans la langue du chargement).
export const REFUSE_DESCRIPTION_MESSAGE =
  "Cette saisie a une description : supprimez-la depuis le détail de la ligne dans l'onglet Liste."; // i18n-ignore: référence FR lue par la spec

const REFUSAL_CODES: ReadonlySet<string> = new Set([...Object.keys(TIME_ENTRY_ERRORS), ...Object.keys(TIMER_ERRORS)]);

// Refus du serveur affiché depuis son code (TIME_ENTRY_ERRORS, TIMER_ERRORS), dans la langue active. Sans code connu
// dans le corps de l'erreur, null : l'appelant retombe sur le message propre à son action.
export function refusalMessage(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const body = error.body;
  const code = typeof body === "object" && body !== null ? (body as { code?: unknown }).code : undefined;
  if (typeof code !== "string" || !REFUSAL_CODES.has(code)) return null;
  return i18n.t(`time-entry:errors.${code}`);
}

export interface GridRowSeed {
  projectId: string;
  projectTitle: string;
  taskId: string | null;
  taskTitle: string | null;
}

export interface GridRow extends GridRowSeed {
  key: string;
  cells: TimeEntryViewDto[][];
  totalMinutes: number;
}

export interface GridModel {
  rows: GridRow[];
  dayTotals: number[];
  weekTotal: number;
}

export type CellKind = "empty" | "single-editable" | "popover";

export type CellCommit =
  | { kind: "none" }
  | { kind: "invalid"; message: string }
  | { kind: "create"; minutes: number }
  | { kind: "patch"; id: string; minutes: number }
  | { kind: "delete"; id: string }
  | { kind: "refuse-description"; message: string };

export type LockReason = "invoiced" | "draft-invoice" | "submitted" | "approved";

export function rowKey(projectId: string, taskId: string | null): string {
  return `${projectId}:${taskId ?? "none"}`;
}

// WR-02 : pendant `isPlaceholderData`, les lignes appartiennent à la requête précédente (possiblement un
// autre membre) : aucune action n'est proposée tant que les données définitives ne sont pas arrivées.
export function canActOnList(flags: { readOnly: boolean; isViewer: boolean; isPlaceholderData: boolean }): boolean {
  return !flags.readOnly && !flags.isViewer && !flags.isPlaceholderData;
}

// D-12 : seules les saisies DRAFT ou REJECTED non facturées sont éditables.
export function isEditableEntry(entry: TimeEntryViewDto): boolean {
  if (entry.invoicedAt !== null) return false;
  return entry.status === TimeEntryStatus.DRAFT || entry.status === TimeEntryStatus.REJECTED;
}

// La facturation prime sur le statut : une saisie approuvée puis facturée s'affiche « facturée ».
export function lockReason(entry: TimeEntryViewDto): LockReason | null {
  if (entry.invoicedAt !== null) return entry.invoiceStatus === "DRAFT" ? "draft-invoice" : "invoiced";
  if (entry.status === TimeEntryStatus.SUBMITTED) return "submitted";
  if (entry.status === TimeEntryStatus.APPROVED) return "approved";
  return null;
}

// D-14 : badge de facturation dérivé du statut de la facture liée (fourni par le serveur), jamais de invoicedAt.
export function billingBadge(entry: Pick<TimeEntryViewDto, "status" | "invoiceStatus">): {
  label: string;
  badge: string;
} {
  if (entry.invoiceStatus === "DRAFT") return DRAFT_INVOICE_BADGE;
  if (entry.invoiceStatus === "ISSUED" || entry.invoiceStatus === "PAID") return INVOICED_BADGE;
  return TIME_ENTRY_STATUS_META[entry.status];
}

function activeLocale(): string {
  return intlLocale(toAppLanguage(i18n.language));
}

function compareRows(a: GridRowSeed, b: GridRowSeed): number {
  const locale = activeLocale();
  const byProject = a.projectTitle.localeCompare(b.projectTitle, locale);
  if (byProject !== 0) return byProject;
  // Sans tâche en premier, puis par titre de tâche.
  if (a.taskTitle === null && b.taskTitle !== null) return -1;
  if (a.taskTitle !== null && b.taskTitle === null) return 1;
  const byTask = (a.taskTitle ?? "").localeCompare(b.taskTitle ?? "", locale);
  if (byTask !== 0) return byTask;
  return rowKey(a.projectId, a.taskId).localeCompare(rowKey(b.projectId, b.taskId));
}

function emptyCells(): TimeEntryViewDto[][] {
  return Array.from({ length: DAYS_IN_WEEK }, () => []);
}

function sumMinutes(entries: readonly TimeEntryViewDto[]): number {
  return entries.reduce((total, e) => total + e.durationMinutes, 0);
}

// D-06/D-07 : une ligne par couple projet/tâche ayant du temps dans la semaine, plus les lignes ajoutées
// localement (D-07) placées après, dans l'ordre d'insertion. Une saisie n'est jamais fusionnée avec une autre.
export function buildGrid(
  entries: readonly TimeEntryViewDto[],
  days: readonly string[],
  extraRows: readonly GridRowSeed[],
): GridModel {
  const dayIndex = new Map(days.map((day, index) => [day, index] as const));
  const seeds = new Map<string, GridRowSeed>();
  const cellsByKey = new Map<string, TimeEntryViewDto[][]>();

  for (const entry of entries) {
    const index = dayIndex.get(entry.date.slice(0, YMD_LENGTH));
    if (index === undefined) continue;
    const key = rowKey(entry.projectId, entry.taskId);
    let cells = cellsByKey.get(key);
    if (cells === undefined) {
      cells = emptyCells();
      cellsByKey.set(key, cells);
      seeds.set(key, {
        projectId: entry.projectId,
        projectTitle: entry.projectTitle,
        taskId: entry.taskId,
        taskTitle: entry.taskTitle,
      });
    }
    cells[index].push(entry);
  }

  const dataSeeds = [...seeds.values()].sort(compareRows);
  const knownKeys = new Set(seeds.keys());
  const localSeeds: GridRowSeed[] = [];
  for (const seed of extraRows) {
    const key = rowKey(seed.projectId, seed.taskId);
    if (knownKeys.has(key)) continue;
    knownKeys.add(key);
    localSeeds.push(seed);
  }

  const rows: GridRow[] = [...dataSeeds, ...localSeeds].map((seed) => {
    const key = rowKey(seed.projectId, seed.taskId);
    const cells = cellsByKey.get(key) ?? emptyCells();
    return { ...seed, key, cells, totalMinutes: sumMinutes(cells.flat()) };
  });

  const dayTotals = Array.from({ length: DAYS_IN_WEEK }, (_, i) =>
    rows.reduce((total, row) => total + sumMinutes(row.cells[i]), 0),
  );
  return { rows, dayTotals, weekTotal: dayTotals.reduce((a, b) => a + b, 0) };
}

// A-02 : 0 saisie -> champ vide ; 1 seule saisie modifiable -> champ en place ; tout le reste -> popover.
export function classifyCell(entries: readonly TimeEntryViewDto[]): CellKind {
  if (entries.length === 0) return "empty";
  if (entries.length === 1 && isEditableEntry(entries[0])) return "single-editable";
  return "popover";
}

function hasDescription(entry: TimeEntryViewDto): boolean {
  return (entry.description ?? "").trim() !== "";
}

// Décision pure appliquée à la validation (blur ou Entrée) d'une cellule (A-04, D-06, D-09).
// Retourne `none` quand la valeur normalisée égale la valeur serveur : Entrée puis blur ne crée jamais deux fois.
export function commitCell(raw: string, entries: readonly TimeEntryViewDto[]): CellCommit {
  if (entries.length > 1) return { kind: "none" };
  const existing = entries[0];
  if (existing !== undefined && !isEditableEntry(existing)) return { kind: "none" };

  const text = raw.trim();
  const minutes = text === "" ? 0 : parseDuration(text);
  if (minutes === null) return { kind: "invalid", message: DURATION_MESSAGES.invalid };

  if (minutes === 0) {
    if (existing === undefined) return { kind: "none" };
    if (hasDescription(existing)) return { kind: "refuse-description", message: i18n.t("time-entry:messages.refuse_description") };
    return { kind: "delete", id: existing.id };
  }

  const check = validateMinutes(minutes);
  if (check !== "ok") return { kind: "invalid", message: DURATION_MESSAGES[check] };

  if (existing === undefined) return { kind: "create", minutes };
  if (existing.durationMinutes === minutes) return { kind: "none" };
  return { kind: "patch", id: existing.id, minutes };
}

// === Libellés de semaine et de jour (langue active, calculés en UTC sur des dates calendaires) ===

function utcDate(ymd: string): Date {
  const [year, month, day] = ymd.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function formatPart(ymd: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(activeLocale(), { ...options, timeZone: UTC }).format(utcDate(ymd));
}

export function weekLabel(bounds: Pick<WeekBounds, "from" | "to">): string {
  const { from, to } = bounds;
  const fromDay = formatPart(from, { day: "numeric" });
  const toDay = formatPart(to, { day: "numeric" });
  const fromYear = formatPart(from, { year: "numeric" });
  const toYear = formatPart(to, { year: "numeric" });

  if (fromYear !== toYear) {
    const fromMonth = formatPart(from, { month: "short" });
    const toMonth = formatPart(to, { month: "short" });
    return i18n.t("time-entry:week.cross_year", { fromDay, fromMonth, fromYear, toDay, toMonth, toYear });
  }
  const fromMonthLong = formatPart(from, { month: "long" });
  const toMonthLong = formatPart(to, { month: "long" });
  if (fromMonthLong === toMonthLong) {
    return i18n.t("time-entry:week.same_month", { fromDay, toDay, month: toMonthLong, year: toYear });
  }
  const fromMonth = formatPart(from, { month: "short" });
  const toMonth = formatPart(to, { month: "short" });
  return i18n.t("time-entry:week.cross_month", { fromDay, fromMonth, toDay, toMonth, year: toYear });
}

export function dayHeader(ymd: string): { short: string; full: string } {
  const day = formatPart(ymd, { day: "numeric" });
  return {
    short: `${formatPart(ymd, { weekday: "short" })} ${day}`,
    full: `${formatPart(ymd, { weekday: "long" })} ${day} ${formatPart(ymd, { month: "long" })}`,
  };
}

export interface WeekSummary {
  draftCount: number;
  draftMinutes: number;
  rejectedCount: number;
}

// Pied de grille (D-13) : brouillons soumissibles (hors facturées) et rejetées (A-07, non soumises par le bouton).
export function weekSummary(entries: readonly TimeEntryViewDto[]): WeekSummary {
  const drafts = entries.filter((e) => e.status === TimeEntryStatus.DRAFT && e.invoicedAt === null);
  return {
    draftCount: drafts.length,
    draftMinutes: sumMinutes(drafts),
    rejectedCount: entries.filter((e) => e.status === TimeEntryStatus.REJECTED).length,
  };
}

// A-12 : exécute `worker` par lots de `concurrency` (Promise.allSettled) ; un échec n'interrompt pas les autres.
export async function runInBatches<T>(
  items: readonly T[],
  worker: (item: T) => Promise<unknown>,
  concurrency: number = BATCH_CONCURRENCY,
): Promise<{ ok: T[]; failed: T[] }> {
  const ok: T[] = [];
  const failed: T[] = [];
  for (let start = 0; start < items.length; start += concurrency) {
    const chunk = items.slice(start, start + concurrency);
    const results = await Promise.allSettled(chunk.map((item) => worker(item)));
    results.forEach((result, i) => {
      (result.status === "fulfilled" ? ok : failed).push(chunk[i]);
    });
  }
  return { ok, failed };
}
