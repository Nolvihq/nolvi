import { describe, expect, it } from "vitest";
import { TimeEntryStatus, weekBounds, type TimeEntryViewDto } from "@kessel/shared";
import {
  billingBadge,
  buildGrid,
  canActOnList,
  classifyCell,
  commitCell,
  dayHeader,
  DURATION_MESSAGES,
  isEditableEntry,
  lockReason,
  REFUSE_DESCRIPTION_MESSAGE,
  rowKey,
  runInBatches,
  weekLabel,
  weekSummary,
} from "./model";
import { DRAFT_INVOICE_BADGE, INVOICED_BADGE, LOCK_TOOLTIPS, TIME_ENTRY_STATUS_META } from "./status";

const WEEK = weekBounds("2026-10-14");

let seq = 0;
function entry(overrides: Partial<TimeEntryViewDto> = {}): TimeEntryViewDto {
  seq += 1;
  return {
    id: `e${seq}`,
    projectId: "p1",
    taskId: null,
    userId: "u1",
    date: "2026-10-12T00:00:00.000Z",
    durationMinutes: 90,
    description: null,
    billable: true,
    hourlyRate: "100",
    status: TimeEntryStatus.DRAFT,
    approvedById: null,
    approvedAt: null,
    invoicedAt: null,
    invoiceStatus: null,
    createdAt: "2026-10-12T08:00:00.000Z",
    updatedAt: "2026-10-12T08:00:00.000Z",
    projectTitle: "Refonte site",
    taskTitle: null,
    userName: "Anis",
    userEmail: "anis@example.com",
    ...overrides,
  };
}

describe("isEditableEntry", () => {
  it("DRAFT non facturee -> true", () => {
    expect(isEditableEntry(entry())).toBe(true);
  });
  it("REJECTED non facturee -> true", () => {
    expect(isEditableEntry(entry({ status: TimeEntryStatus.REJECTED }))).toBe(true);
  });
  it("SUBMITTED -> false", () => {
    expect(isEditableEntry(entry({ status: TimeEntryStatus.SUBMITTED }))).toBe(false);
  });
  it("APPROVED -> false", () => {
    expect(isEditableEntry(entry({ status: TimeEntryStatus.APPROVED }))).toBe(false);
  });
  it("DRAFT facturee -> false", () => {
    expect(isEditableEntry(entry({ invoicedAt: "2026-10-13T00:00:00.000Z" }))).toBe(false);
  });
  it("REJECTED facturee -> false", () => {
    expect(
      isEditableEntry(entry({ status: TimeEntryStatus.REJECTED, invoicedAt: "2026-10-13T00:00:00.000Z" })),
    ).toBe(false);
  });
});

describe("lockReason", () => {
  it("editable -> null", () => {
    expect(lockReason(entry())).toBeNull();
  });
  it("SUBMITTED -> submitted", () => {
    expect(lockReason(entry({ status: TimeEntryStatus.SUBMITTED }))).toBe("submitted");
  });
  it("APPROVED -> approved", () => {
    expect(lockReason(entry({ status: TimeEntryStatus.APPROVED }))).toBe("approved");
  });
  it("facturee prioritaire sur le statut", () => {
    expect(
      lockReason(entry({ status: TimeEntryStatus.APPROVED, invoicedAt: "2026-10-13T00:00:00.000Z" })),
    ).toBe("invoiced");
  });
});

describe("lockReason brouillon de facture (D-14)", () => {
  const INVOICED_AT = "2026-10-13T00:00:00.000Z";
  it("invoicedAt pose + DRAFT -> draft-invoice", () => {
    expect(lockReason(entry({ invoicedAt: INVOICED_AT, invoiceStatus: "DRAFT" }))).toBe("draft-invoice");
  });
  it("invoicedAt pose + ISSUED -> invoiced", () => {
    expect(lockReason(entry({ invoicedAt: INVOICED_AT, invoiceStatus: "ISSUED" }))).toBe("invoiced");
  });
  it("invoicedAt pose + PAID -> invoiced", () => {
    expect(lockReason(entry({ invoicedAt: INVOICED_AT, invoiceStatus: "PAID" }))).toBe("invoiced");
  });
  it("invoicedAt pose + invoiceStatus null (legacy) -> invoiced", () => {
    expect(lockReason(entry({ invoicedAt: INVOICED_AT, invoiceStatus: null }))).toBe("invoiced");
  });
  it("le verrou reste porte par invoicedAt : brouillon de facture -> non editable", () => {
    expect(isEditableEntry(entry({ invoicedAt: INVOICED_AT, invoiceStatus: "DRAFT" }))).toBe(false);
  });
  it("tooltip draft-invoice", () => {
    expect(LOCK_TOOLTIPS["draft-invoice"]).toBe(
      "Incluse dans un brouillon de facture. Verrouillée jusqu'à la suppression du brouillon.",
    );
  });
});

describe("billingBadge (D-14)", () => {
  it("sans facture -> badge du statut", () => {
    expect(billingBadge({ status: TimeEntryStatus.APPROVED, invoiceStatus: null })).toBe(
      TIME_ENTRY_STATUS_META.APPROVED,
    );
  });
  it("facture DRAFT -> En brouillon (ambre)", () => {
    const badge = billingBadge({ status: TimeEntryStatus.APPROVED, invoiceStatus: "DRAFT" });
    expect(badge).toBe(DRAFT_INVOICE_BADGE);
    expect(badge.label).toBe("En brouillon");
    expect(badge.badge).toBe("bg-amber-50 text-amber-700");
  });
  it("facture ISSUED -> Facturé", () => {
    expect(billingBadge({ status: TimeEntryStatus.APPROVED, invoiceStatus: "ISSUED" })).toBe(INVOICED_BADGE);
  });
  it("facture PAID -> Facturé", () => {
    expect(billingBadge({ status: TimeEntryStatus.APPROVED, invoiceStatus: "PAID" })).toBe(INVOICED_BADGE);
  });
});

describe("buildGrid", () => {
  it("aucune saisie, aucune ligne -> grille vide a 7 totaux nuls", () => {
    const grid = buildGrid([], WEEK.days, []);
    expect(grid.rows).toEqual([]);
    expect(grid.dayTotals).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(grid.weekTotal).toBe(0);
  });

  it("une ligne par couple projet/tache avec 7 cellules", () => {
    const grid = buildGrid([entry()], WEEK.days, []);
    expect(grid.rows).toHaveLength(1);
    expect(grid.rows[0].cells).toHaveLength(7);
    expect(grid.rows[0].key).toBe(rowKey("p1", null));
  });

  it("place la saisie dans la cellule du bon jour (date.slice(0,10))", () => {
    const grid = buildGrid([entry({ date: "2026-10-14T00:00:00.000Z" })], WEEK.days, []);
    expect(grid.rows[0].cells[2]).toHaveLength(1);
    expect(grid.rows[0].cells[0]).toHaveLength(0);
  });

  it("ignore les saisies hors de la semaine", () => {
    const grid = buildGrid([entry({ date: "2026-10-19T00:00:00.000Z" })], WEEK.days, []);
    expect(grid.rows).toEqual([]);
    expect(grid.weekTotal).toBe(0);
  });

  it("calcule total de ligne, totaux par jour et total de semaine", () => {
    const grid = buildGrid(
      [
        entry({ durationMinutes: 60, date: "2026-10-12T00:00:00.000Z" }),
        entry({ durationMinutes: 30, date: "2026-10-12T00:00:00.000Z" }),
        entry({ durationMinutes: 120, date: "2026-10-13T00:00:00.000Z" }),
        entry({ projectId: "p2", projectTitle: "Zeta", durationMinutes: 45, date: "2026-10-13T00:00:00.000Z" }),
      ],
      WEEK.days,
      [],
    );
    expect(grid.rows[0].totalMinutes).toBe(210);
    expect(grid.rows[1].totalMinutes).toBe(45);
    expect(grid.dayTotals).toEqual([90, 165, 0, 0, 0, 0, 0]);
    expect(grid.weekTotal).toBe(255);
  });

  it("n'additionne jamais les saisies : la cellule garde chaque saisie", () => {
    const grid = buildGrid(
      [entry({ durationMinutes: 60 }), entry({ durationMinutes: 30 })],
      WEEK.days,
      [],
    );
    expect(grid.rows[0].cells[0]).toHaveLength(2);
  });

  it("trie par titre de projet croissant", () => {
    const grid = buildGrid(
      [
        entry({ projectId: "pz", projectTitle: "Zeta" }),
        entry({ projectId: "pa", projectTitle: "Alpha" }),
        entry({ projectId: "pe", projectTitle: "Ecole" }),
      ],
      WEEK.days,
      [],
    );
    expect(grid.rows.map((r) => r.projectTitle)).toEqual(["Alpha", "Ecole", "Zeta"]);
  });

  it("trie avec la locale fr (accents)", () => {
    const grid = buildGrid(
      [
        entry({ projectId: "pz", projectTitle: "Zoo" }),
        entry({ projectId: "pe", projectTitle: "Écran" }),
        entry({ projectId: "pf", projectTitle: "Fête" }),
      ],
      WEEK.days,
      [],
    );
    expect(grid.rows.map((r) => r.projectTitle)).toEqual(["Écran", "Fête", "Zoo"]);
  });

  it("ligne sans tache avant les lignes avec tache, puis par titre de tache", () => {
    const grid = buildGrid(
      [
        entry({ taskId: "t2", taskTitle: "Wireframes" }),
        entry({ taskId: "t1", taskTitle: "Audit" }),
        entry({ taskId: null, taskTitle: null }),
      ],
      WEEK.days,
      [],
    );
    expect(grid.rows.map((r) => r.taskTitle)).toEqual([null, "Audit", "Wireframes"]);
  });

  it("ajoute les lignes locales apres les lignes de donnees, dans l'ordre d'insertion", () => {
    const grid = buildGrid([entry({ projectTitle: "Zeta", projectId: "pz" })], WEEK.days, [
      { projectId: "pb", projectTitle: "Beta", taskId: null, taskTitle: null },
      { projectId: "pa", projectTitle: "Alpha", taskId: "t1", taskTitle: "Audit" },
    ]);
    expect(grid.rows.map((r) => r.projectTitle)).toEqual(["Zeta", "Beta", "Alpha"]);
    expect(grid.rows[1].cells.every((c) => c.length === 0)).toBe(true);
    expect(grid.rows[1].totalMinutes).toBe(0);
  });

  it("ne duplique pas une ligne locale dont la cle existe deja", () => {
    const grid = buildGrid([entry()], WEEK.days, [
      { projectId: "p1", projectTitle: "Refonte site", taskId: null, taskTitle: null },
    ]);
    expect(grid.rows).toHaveLength(1);
  });

  it("ne duplique pas deux lignes locales identiques", () => {
    const seed = { projectId: "pb", projectTitle: "Beta", taskId: null, taskTitle: null };
    const grid = buildGrid([], WEEK.days, [seed, seed]);
    expect(grid.rows).toHaveLength(1);
  });
});

describe("classifyCell", () => {
  it("[] -> empty", () => {
    expect(classifyCell([])).toBe("empty");
  });
  it("[1 modifiable] -> single-editable", () => {
    expect(classifyCell([entry()])).toBe("single-editable");
  });
  it("[1 verrouillee] -> popover", () => {
    expect(classifyCell([entry({ status: TimeEntryStatus.SUBMITTED })])).toBe("popover");
  });
  it("[2 modifiables] -> popover", () => {
    expect(classifyCell([entry(), entry()])).toBe("popover");
  });
});

describe("commitCell", () => {
  it("vide sur cellule vide -> none", () => {
    expect(commitCell("", [])).toEqual({ kind: "none" });
  });
  it("0 sur cellule vide -> none", () => {
    expect(commitCell("0", [])).toEqual({ kind: "none" });
  });
  it("1:30 sur cellule vide -> create 90", () => {
    expect(commitCell("1:30", [])).toEqual({ kind: "create", minutes: 90 });
  });
  it("meme valeur normalisee -> none", () => {
    expect(commitCell("1,5", [entry({ durationMinutes: 90 })])).toEqual({ kind: "none" });
  });
  it("valeur differente -> patch", () => {
    const e = entry({ durationMinutes: 90 });
    expect(commitCell("2", [e])).toEqual({ kind: "patch", id: e.id, minutes: 120 });
  });
  it("vide sur saisie sans description -> delete", () => {
    const e = entry();
    expect(commitCell("", [e])).toEqual({ kind: "delete", id: e.id });
  });
  it("0:00 sur saisie sans description -> delete", () => {
    const e = entry();
    expect(commitCell("0:00", [e])).toEqual({ kind: "delete", id: e.id });
  });
  it("description blanche comptee comme absente -> delete", () => {
    const e = entry({ description: "   " });
    expect(commitCell("", [e])).toEqual({ kind: "delete", id: e.id });
  });
  it("0 sur saisie avec description -> refuse-description", () => {
    expect(commitCell("0", [entry({ description: "Maquettes" })])).toEqual({
      kind: "refuse-description",
      message: REFUSE_DESCRIPTION_MESSAGE,
    });
  });
  it("texte illisible -> invalid", () => {
    expect(commitCell("abc", [])).toEqual({ kind: "invalid", message: DURATION_MESSAGES.invalid });
    expect(DURATION_MESSAGES.invalid).toBe("Durée invalide. Saisissez par exemple 1:30, 1h30 ou 1,5.");
  });
  it("25 h -> invalid max", () => {
    expect(commitCell("25", [])).toEqual({ kind: "invalid", message: DURATION_MESSAGES.max });
    expect(DURATION_MESSAGES.max).toBe("Une saisie ne peut pas dépasser 24 h.");
  });
  it("invalide meme sur saisie existante", () => {
    expect(commitCell("abc", [entry()])).toEqual({ kind: "invalid", message: DURATION_MESSAGES.invalid });
  });
  it("deux saisies -> none (la cellule passe par le popover)", () => {
    expect(commitCell("1:00", [entry(), entry()])).toEqual({ kind: "none" });
  });
  it("saisie verrouillee -> none", () => {
    expect(commitCell("2", [entry({ status: TimeEntryStatus.SUBMITTED })])).toEqual({ kind: "none" });
  });
  it("Entree puis blur : la 2e validation avec la valeur normalisee est none", () => {
    const first = commitCell("1:30", []);
    expect(first).toEqual({ kind: "create", minutes: 90 });
    expect(commitCell("1:30", [entry({ durationMinutes: 90 })])).toEqual({ kind: "none" });
  });
});

describe("weekLabel", () => {
  it("meme mois", () => {
    expect(weekLabel(weekBounds("2026-10-14"))).toBe("Semaine du 12 au 18 octobre 2026");
  });
  it("deux mois, meme annee", () => {
    expect(weekLabel(weekBounds("2026-09-30"))).toBe("Semaine du 28 sept. au 4 oct. 2026");
  });
  it("deux annees", () => {
    expect(weekLabel(weekBounds("2026-12-31"))).toBe("Semaine du 28 déc. 2026 au 3 janv. 2027");
  });
});

describe("dayHeader", () => {
  it("lundi 12 octobre 2026", () => {
    expect(dayHeader("2026-10-12")).toEqual({ short: "lun. 12", full: "lundi 12 octobre" });
  });
  it("dimanche 18 octobre 2026", () => {
    expect(dayHeader("2026-10-18")).toEqual({ short: "dim. 18", full: "dimanche 18 octobre" });
  });
});

describe("weekSummary", () => {
  it("aucune saisie", () => {
    expect(weekSummary([])).toEqual({ draftCount: 0, draftMinutes: 0, rejectedCount: 0 });
  });
  it("compte les brouillons non factures et les rejetees", () => {
    const summary = weekSummary([
      entry({ durationMinutes: 60 }),
      entry({ durationMinutes: 30 }),
      entry({ status: TimeEntryStatus.REJECTED, durationMinutes: 15 }),
      entry({ status: TimeEntryStatus.SUBMITTED, durationMinutes: 20 }),
      entry({ invoicedAt: "2026-10-13T00:00:00.000Z", durationMinutes: 99 }),
    ]);
    expect(summary).toEqual({ draftCount: 2, draftMinutes: 90, rejectedCount: 1 });
  });
});

describe("runInBatches", () => {
  it("liste vide -> rien", async () => {
    expect(await runInBatches([], async () => undefined)).toEqual({ ok: [], failed: [] });
  });

  it("separe succes et echecs en conservant l'ordre", async () => {
    const result = await runInBatches([1, 2, 3, 4], async (n) => {
      if (n % 2 === 0) throw new Error("boom");
      return n;
    });
    expect(result).toEqual({ ok: [1, 3], failed: [2, 4] });
  });

  it("n'execute jamais plus de 5 workers en parallele", async () => {
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 12 }, (_, i) => i);
    const result = await runInBatches(items, async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    });
    expect(peak).toBeLessThanOrEqual(5);
    expect(result.ok).toHaveLength(12);
  });

  it("respecte une concurrence personnalisee", async () => {
    let active = 0;
    let peak = 0;
    await runInBatches([1, 2, 3, 4, 5, 6], async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    }, 2);
    expect(peak).toBeLessThanOrEqual(2);
  });
});

describe("canActOnList", () => {
  const base = { readOnly: false, isViewer: false, isPlaceholderData: false };
  it("autorise sans aucun drapeau", () => {
    expect(canActOnList(base)).toBe(true);
  });
  it("refuse en lecture seule", () => {
    expect(canActOnList({ ...base, readOnly: true })).toBe(false);
  });
  it("refuse pour un viewer", () => {
    expect(canActOnList({ ...base, isViewer: true })).toBe(false);
  });
  it("refuse pendant les données de remplacement", () => {
    expect(canActOnList({ ...base, isPlaceholderData: true })).toBe(false);
  });
});
