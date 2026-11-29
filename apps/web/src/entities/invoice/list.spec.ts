import { describe, expect, it } from "vitest";
import type { InvoiceListItemDto } from "@kessel/shared";
import {
  DEFAULT_FILTERS,
  filterInvoices,
  filtersToParams,
  paginate,
  parseFilters,
  sortInvoices,
} from "./list";

const NOW = new Date("2026-10-18T10:00:00Z");
let seq = 0;
const item = (over: Partial<InvoiceListItemDto> = {}): InvoiceListItemDto => ({
  id: `i${++seq}`,
  status: "ISSUED",
  docType: "INVOICE",
  series: "FA",
  invoiceNumber: `FA-2026-${String(seq).padStart(4, "0")}`,
  issuedAt: "2026-10-01T09:00:00Z",
  dueDate: "2026-11-01T00:00:00Z",
  htTotal: "100.00",
  vatTotal: "20.00",
  ttcTotal: "120.00",
  currency: "EUR",
  overdue: false,
  lastReminderAt: null,
  reminderCount: 0,
  facturxStatus: null,
  facturxError: null,
  createdAt: "2026-10-01T08:00:00Z",
  clientOrgId: "c1",
  clientName: "Client",
  projectId: null,
  projectTitle: null,
  correctedInvoiceId: null,
  hasCreditNote: false,
  hasBudgetLines: false,
  isDeposit: false,
  ...over,
});

describe("filterInvoices", () => {
  it("par statut affiché OVERDUE", () => {
    const late = item({ dueDate: "2026-10-01T00:00:00Z" });
    const ok = item();
    expect(filterInvoices([late, ok], { ...DEFAULT_FILTERS, status: "OVERDUE" }, NOW)).toEqual([late]);
  });
  it("par client", () => {
    const a = item({ clientOrgId: "c2" });
    expect(filterInvoices([a, item()], { ...DEFAULT_FILTERS, clientOrgId: "c2" }, NOW)).toEqual([a]);
  });
  it("période incluse sur issuedAt, createdAt pour un brouillon", () => {
    const issued = item({ issuedAt: "2026-10-10T09:00:00Z" });
    const draft = item({ status: "DRAFT", issuedAt: null, invoiceNumber: null, createdAt: "2026-10-20T09:00:00Z" });
    const f = { ...DEFAULT_FILTERS, from: "2026-10-10", to: "2026-10-20" };
    expect(filterInvoices([issued, draft], f, NOW)).toEqual([issued, draft]);
    expect(filterInvoices([issued, draft], { ...f, to: "2026-10-19" }, NOW)).toEqual([issued]);
    expect(filterInvoices([issued, draft], { ...f, from: "2026-10-11" }, NOW)).toEqual([draft]);
  });
});

describe("sortInvoices", () => {
  it("createdAt décroissant sans muter l'entrée", () => {
    const a = item({ createdAt: "2026-10-01T00:00:00Z" });
    const b = item({ createdAt: "2026-10-05T00:00:00Z" });
    const input = [a, b];
    expect(sortInvoices(input, { key: "createdAt", dir: "desc" })).toEqual([b, a]);
    expect(input).toEqual([a, b]);
  });
  it("dueDate avec null en dernier dans les deux sens", () => {
    const a = item({ dueDate: "2026-11-01T00:00:00Z" });
    const b = item({ dueDate: "2026-12-01T00:00:00Z" });
    const n = item({ dueDate: null });
    expect(sortInvoices([n, b, a], { key: "dueDate", dir: "asc" })).toEqual([a, b, n]);
    expect(sortInvoices([n, a, b], { key: "dueDate", dir: "desc" })).toEqual([b, a, n]);
  });
  it("ttcTotal numérique", () => {
    const a = item({ ttcTotal: "9.00" });
    const b = item({ ttcTotal: "100.00" });
    expect(sortInvoices([b, a], { key: "ttcTotal", dir: "asc" })).toEqual([a, b]);
  });
});

describe("paginate", () => {
  const all = Array.from({ length: 53 }, (_, i) => i);
  it("page 3 de 25 = 3 éléments", () => {
    const p = paginate(all, 3, 25);
    expect(p.items).toHaveLength(3);
    expect(p.pageCount).toBe(3);
  });
  it("page hors borne ramenée à la dernière", () => {
    expect(paginate(all, 99, 25).page).toBe(3);
    expect(paginate(all, 0, 25).page).toBe(1);
  });
  it("liste vide : 1 page", () => {
    expect(paginate([], 1)).toEqual({ items: [], page: 1, pageCount: 1 });
  });
});

describe("parseFilters / filtersToParams", () => {
  it("aller-retour", () => {
    const f = { status: "PAID" as const, clientOrgId: "c9", from: "2026-01-01", to: "2026-02-01" };
    const params = filtersToParams(f, 2);
    expect(parseFilters(params)).toEqual({ filters: f, page: 2 });
  });
  it("valeurs invalides ignorées", () => {
    const parsed = parseFilters(new URLSearchParams("status=NOPE&from=abc&page=-3"));
    expect(parsed).toEqual({ filters: DEFAULT_FILTERS, page: 1 });
  });
  it("défauts : aucun paramètre", () => {
    expect(filtersToParams(DEFAULT_FILTERS, 1).toString()).toBe("");
  });
});
