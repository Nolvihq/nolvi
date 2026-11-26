import { EINVOICING_DEADLINE, type EInvoiceProvider, type EInvoicingReadinessDto } from "@kessel/shared";
import { parisDate } from "@/entities/invoice/model";
import type { Hue } from "./transmission-model";

// Fonctions pures de l'état de préparation (07-UI-SPEC S2 et S3, EINV-07, D-11, D-13).
// Le serveur reste l'autorité : chaque fonction lit un champ du DTO ou la constante partagée de l'échéance,
// aucune ne calcule le verdict, un compte ou un périmètre (T-07-54).
// Aucun `t()` à la portée du module : les tables rendent des clés `einvoicing:...`, résolues à l'appel.

const MS_PER_DAY = 86_400_000;

// Numéro de jour calendaire d'une date YYYY-MM-DD : la différence de deux numéros est un nombre de jours entiers,
// sans effet de l'heure d'été.
function dayNumber(ymd: string): number {
  const [year, month, day] = ymd.split("-").map(Number);
  return Math.floor(Date.UTC(year as number, (month as number) - 1, day as number) / MS_PER_DAY);
}

// Jours calendaires Europe/Paris entre aujourd'hui et l'échéance : 0 le jour même, négatif une fois passée.
export function daysUntilDeadline(now: Date): number {
  return dayNumber(EINVOICING_DEADLINE) - dayNumber(parisDate(now));
}

export type CountdownView = { kind: "future"; days: number } | { kind: "today" } | { kind: "passed" };

export function countdownView(days: number): CountdownView {
  if (days > 0) return { kind: "future", days };
  if (days === 0) return { kind: "today" };
  return { kind: "passed" };
}

// Le verdict est celui du serveur : jamais dérivé des blocs (D-13, UI-SPEC A-06).
export function readinessOverall(dto: Pick<EInvoicingReadinessDto, "overall">): EInvoicingReadinessDto["overall"] {
  return dto.overall;
}

const PROVIDER_LABEL: Record<EInvoiceProvider, string> = { SUPER_PDP: "SUPER PDP" }; // nom de marque, pas une traduction

export function providerLabel(provider: EInvoiceProvider | null): string {
  return provider === null ? PROVIDER_LABEL.SUPER_PDP : PROVIDER_LABEL[provider];
}

export type BlockState = "done" | "todo" | "info";

export interface ConnectionBlockView {
  state: Exclude<BlockState, "info">;
  messageKey: string;
  // Lien en page vers la carte de connexion ; null quand rien n'est à faire.
  linkKey: string | null;
}

const CONNECTION_NONE: ConnectionBlockView = {
  state: "todo",
  messageKey: "einvoicing:readiness.connection.none",
  linkKey: "einvoicing:readiness.connection.link_connect",
};
const CONNECTION_BLOCKED: ConnectionBlockView = {
  state: "todo",
  messageKey: "einvoicing:readiness.connection.blocked",
  linkKey: "einvoicing:readiness.connection.link_fix",
};
const CONNECTION_SANDBOX: ConnectionBlockView = {
  state: "todo",
  messageKey: "einvoicing:readiness.connection.sandbox",
  linkKey: "einvoicing:readiness.connection.link_fix",
};
const CONNECTION_LAST_FAILED: ConnectionBlockView = {
  state: "todo",
  messageKey: "einvoicing:readiness.connection.last_failed",
  linkKey: "einvoicing:readiness.connection.link_fix",
};
const CONNECTION_OK: ConnectionBlockView = {
  state: "done",
  messageKey: "einvoicing:readiness.connection.ok",
  linkKey: null,
};

// Le bloc suit `connection.ready` du serveur (connectée, production, dernier test non échoué) ; le reste ne choisit
// que la phrase de ce qu'il y a à faire.
export function connectionBlockView(connection: EInvoicingReadinessDto["connection"]): ConnectionBlockView {
  if (connection.ready) return CONNECTION_OK;
  if (connection.state === "none") return CONNECTION_NONE;
  if (connection.state === "blocked") return CONNECTION_BLOCKED;
  if (connection.env === "sandbox") return CONNECTION_SANDBOX;
  return CONNECTION_LAST_FAILED;
}

type InvoiceCountGroup = keyof EInvoicingReadinessDto["invoices"]["counts"];

export interface InvoiceCountRow {
  group: InvoiceCountGroup;
  labelKey: string;
  hue: Hue;
  count: number;
}

// Ordre fixe des cinq groupes, teintes de la table Color de l'UI-SPEC (aucune teinte nouvelle).
const INVOICE_COUNT_TABLE: readonly { group: InvoiceCountGroup; labelKey: string; hue: Hue }[] = [
  { group: "waiting", labelKey: "einvoicing:readiness.invoices.count.waiting", hue: "progress" },
  { group: "tracked", labelKey: "einvoicing:readiness.invoices.count.tracked", hue: "info" },
  { group: "collected", labelKey: "einvoicing:readiness.invoices.count.collected", hue: "success" },
  { group: "rejected", labelKey: "einvoicing:readiness.invoices.count.rejected", hue: "failure" },
  { group: "failed", labelKey: "einvoicing:readiness.invoices.count.failed", hue: "attention" },
];

// Seuls les groupes non nuls sont listés ; aucun compte n'est recalculé.
export function invoiceCountRows(invoices: Pick<EInvoicingReadinessDto["invoices"], "counts">): InvoiceCountRow[] {
  return INVOICE_COUNT_TABLE.flatMap((entry) => {
    const count = invoices.counts[entry.group];
    return count > 0 ? [{ ...entry, count }] : [];
  });
}

// Factures : info sans aucune facture, à faire dès qu'un rejet ou un envoi manqué existe, sinon fait.
export function invoicesBlockState(invoices: EInvoicingReadinessDto["invoices"]): BlockState {
  if (invoices.total === 0) return "info";
  return invoices.counts.rejected > 0 || invoices.counts.failed > 0 ? "todo" : "done";
}

// Clients : à faire tant qu'un client français n'a pas de SIREN ; les entités publiques sont une simple information.
export function clientsBlockState(clients: EInvoicingReadinessDto["clients"]): Exclude<BlockState, "info"> {
  return clients.frenchWithoutSiren > 0 ? "todo" : "done";
}

export interface CompactTodoItem {
  id: "legal" | "connection" | "invoices" | "clients";
  // Clé du catalogue ; les clés à nombre sont données sans suffixe, i18next choisit `_one` ou `_other` avec `count`.
  textKey: string;
  count: number | null;
}

// Pas de phrase dédiée pour « dernier test échoué » sur la carte d'accueil : la connexion est à rétablir, comme refusée.
function connectionTodoKey(connection: EInvoicingReadinessDto["connection"]): string {
  if (connection.state === "none") return "einvoicing:dashboard.todo.connection_none";
  if (connection.state === "connected" && connection.env === "sandbox") return "einvoicing:dashboard.todo.connection_sandbox";
  return "einvoicing:dashboard.todo.connection_blocked";
}

// Lignes ouvertes de la carte d'accueil (S3), dans l'ordre identité, connexion, factures, clients. Les lignes
// terminées n'y figurent pas ; une facture en erreur est un rejet, un refus ou un envoi manqué.
export function compactTodoItems(dto: EInvoicingReadinessDto): CompactTodoItem[] {
  const items: CompactTodoItem[] = [];
  if (dto.legal.state === "todo") {
    items.push({ id: "legal", textKey: "einvoicing:dashboard.todo.legal", count: dto.legal.missing.length });
  }
  if (!dto.connection.ready) {
    items.push({ id: "connection", textKey: connectionTodoKey(dto.connection), count: null });
  }
  const failedInvoices = dto.invoices.counts.rejected + dto.invoices.counts.failed;
  if (failedInvoices > 0) {
    items.push({ id: "invoices", textKey: "einvoicing:dashboard.todo.invoices", count: failedInvoices });
  }
  if (dto.clients.frenchWithoutSiren > 0) {
    items.push({ id: "clients", textKey: "einvoicing:dashboard.todo.clients", count: dto.clients.frenchWithoutSiren });
  }
  return items;
}
