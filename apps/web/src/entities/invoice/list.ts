import type { InvoiceListItemDto } from "@kessel/shared";
import { deriveInvoiceDisplayStatus } from "./model";
import type { InvoiceDisplayStatus } from "./status";

// Filtres, tri et pagination de la liste des factures (pur, client-side). État porté par l'URL (B-02).

export interface InvoiceListFilters {
  status: InvoiceDisplayStatus | "ALL";
  clientOrgId: string | "ALL";
  from: string | null;
  to: string | null;
}

export const DEFAULT_FILTERS: InvoiceListFilters = { status: "ALL", clientOrgId: "ALL", from: null, to: null };
export const PAGE_SIZE = 25;

export type InvoiceSort = { key: "createdAt" | "dueDate" | "ttcTotal"; dir: "asc" | "desc" };
export const DEFAULT_SORT: InvoiceSort = { key: "createdAt", dir: "desc" };

const STATUS_VALUES: readonly InvoiceDisplayStatus[] = ["DRAFT", "ISSUED", "OVERDUE", "PAID", "CREDIT_NOTE"];

// Date de référence d'une facture : émission, ou création pour un brouillon. Comparaison sur YYYY-MM-DD.
function referenceDay(item: InvoiceListItemDto): string {
  return (item.issuedAt ?? item.createdAt).slice(0, 10);
}

export function filterInvoices(
  items: readonly InvoiceListItemDto[],
  f: InvoiceListFilters,
  now?: Date,
): InvoiceListItemDto[] {
  return items.filter((item) => {
    if (f.status !== "ALL" && deriveInvoiceDisplayStatus(item, now) !== f.status) return false;
    if (f.clientOrgId !== "ALL" && item.clientOrgId !== f.clientOrgId) return false;
    const day = referenceDay(item);
    if (f.from !== null && day < f.from) return false;
    if (f.to !== null && day > f.to) return false;
    return true;
  });
}

function sortValue(item: InvoiceListItemDto, key: InvoiceSort["key"]): number | null {
  if (key === "ttcTotal") return item.ttcTotal === null ? null : Number(item.ttcTotal);
  const raw = key === "dueDate" ? item.dueDate : item.createdAt;
  return raw === null ? null : new Date(raw).getTime();
}

export function sortInvoices(items: readonly InvoiceListItemDto[], sort: InvoiceSort): InvoiceListItemDto[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    const va = sortValue(a, sort.key);
    const vb = sortValue(b, sort.key);
    if (va === null && vb === null) return 0;
    if (va === null) return 1; // null toujours en dernier, quel que soit le sens
    if (vb === null) return -1;
    return (va - vb) * sign;
  });
}

export function paginate<T>(
  items: readonly T[],
  page: number,
  size: number = PAGE_SIZE,
): { items: T[]; page: number; pageCount: number } {
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const safePage = Math.min(Math.max(1, Math.floor(page) || 1), pageCount);
  const start = (safePage - 1) * size;
  return { items: items.slice(start, start + size), page: safePage, pageCount };
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function parseFilters(params: URLSearchParams): { filters: InvoiceListFilters; page: number } {
  const status = params.get("status");
  const client = params.get("client");
  const from = params.get("from");
  const to = params.get("to");
  const page = Number(params.get("page"));
  return {
    filters: {
      status: STATUS_VALUES.includes(status as InvoiceDisplayStatus) ? (status as InvoiceDisplayStatus) : "ALL",
      clientOrgId: client && client !== "ALL" ? client : "ALL",
      from: from !== null && DATE_PATTERN.test(from) ? from : null,
      to: to !== null && DATE_PATTERN.test(to) ? to : null,
    },
    page: Number.isInteger(page) && page >= 1 ? page : 1,
  };
}

export function filtersToParams(f: InvoiceListFilters, page: number): URLSearchParams {
  const params = new URLSearchParams();
  if (f.status !== "ALL") params.set("status", f.status);
  if (f.clientOrgId !== "ALL") params.set("client", f.clientOrgId);
  if (f.from !== null) params.set("from", f.from);
  if (f.to !== null) params.set("to", f.to);
  if (page > 1) params.set("page", String(page));
  return params;
}
