import { describe, expect, it } from "vitest";
import { PROFITABILITY_KEY } from "@/entities/profitability/api";
import { TIME_ENTRIES_KEY } from "@/entities/time-entry/api";
import {
  AVAILABLE_DEPOSITS_KEY,
  BILLABLE_TIME_KEY,
  CREATE_DRAFT_INVALIDATES,
  CREDIT_NOTE_INVALIDATES,
  DELETE_DRAFT_INVALIDATES,
  INVOICES_KEY,
  ISSUE_INVALIDATES,
  MARK_PAID_INVALIDATES,
} from "./keys";

describe("listes d'invalidation par mutation (D-17)", () => {
  it("création de brouillon : INVOICES, BILLABLE_TIME et TIME_ENTRIES", () => {
    expect(CREATE_DRAFT_INVALIDATES).toContainEqual(INVOICES_KEY);
    expect(CREATE_DRAFT_INVALIDATES).toContainEqual(BILLABLE_TIME_KEY);
    expect(CREATE_DRAFT_INVALIDATES).toContainEqual(TIME_ENTRIES_KEY);
  });
  it("suppression de brouillon : INVOICES, TIME_ENTRIES et BILLABLE_TIME", () => {
    expect(DELETE_DRAFT_INVALIDATES).toContainEqual(INVOICES_KEY);
    expect(DELETE_DRAFT_INVALIDATES).toContainEqual(TIME_ENTRIES_KEY);
    expect(DELETE_DRAFT_INVALIDATES).toContainEqual(BILLABLE_TIME_KEY);
  });
  it("mark-paid : INVOICES et PROFITABILITY", () => {
    expect(MARK_PAID_INVALIDATES).toContainEqual(INVOICES_KEY);
    expect(MARK_PAID_INVALIDATES).toContainEqual(PROFITABILITY_KEY);
  });
  it("avoir : INVOICES, TIME_ENTRIES, PROFITABILITY et BILLABLE_TIME (saisies libérées D-12)", () => {
    expect(CREDIT_NOTE_INVALIDATES).toContainEqual(INVOICES_KEY);
    expect(CREDIT_NOTE_INVALIDATES).toContainEqual(TIME_ENTRIES_KEY);
    expect(CREDIT_NOTE_INVALIDATES).toContainEqual(PROFITABILITY_KEY);
    expect(CREDIT_NOTE_INVALIDATES).toContainEqual(BILLABLE_TIME_KEY);
  });
  it("acomptes disponibles : préfixés par INVOICES_KEY, donc invalidés avec les factures", () => {
    expect(AVAILABLE_DEPOSITS_KEY.slice(0, INVOICES_KEY.length)).toEqual([...INVOICES_KEY]);
    expect(AVAILABLE_DEPOSITS_KEY).toContain("available-deposits");
    for (const keys of [CREATE_DRAFT_INVALIDATES, ISSUE_INVALIDATES, CREDIT_NOTE_INVALIDATES]) {
      expect(keys).toContainEqual(INVOICES_KEY);
    }
  });
  it("émission : INVOICES, TIME_ENTRIES, PROFITABILITY (comportement historique)", () => {
    expect(ISSUE_INVALIDATES).toContainEqual(INVOICES_KEY);
    expect(ISSUE_INVALIDATES).toContainEqual(TIME_ENTRIES_KEY);
    expect(ISSUE_INVALIDATES).toContainEqual(PROFITABILITY_KEY);
  });
});
