import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  addApprovedTime,
  apiAs,
  createCreditNote,
  createDraft,
  createProject,
  issueInvoice,
  uniqueTitle,
} from "../fixtures/composition-data";
import { storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";

// UAT v1.2 07 #3 (carte « Temps et taux horaire » de la fiche projet, owner puis member) et 07 #7 (badges
// « En brouillon » / « Facturé » des saisies et contenu du CSV de temps). L'ouverture du CSV dans Excel FR reste un
// contrôle humain (plan 01-20) : ici on vérifie les octets (BOM), le séparateur, les décimales et les accents.

const SLOW_UI_TIMEOUT_MS = 15_000;
const WEEK_MONDAY = "2026-03-09";
const CSV_FROM = "2026-03-01";
const CSV_TO = "2026-03-31";
const CSV_DIR = resolve(__dirname, "../artifacts/uat");
const BOM = [0xef, 0xbb, 0xbf];
const CSV_COLUMNS = 9;
const STATUS_COLUMN = 8;
const HOURS_COLUMN = 4;
const RATE_COLUMN = 5;
const AMOUNT_COLUMN = 6;
const TIME_ENTRIES = [
  { date: "2026-03-09", minutes: 120, description: "Atelier de cadrage" },
  { date: "2026-03-10", minutes: 90, description: "Maquettes écran" },
];

async function toastText(page: Page, pattern: RegExp): Promise<string> {
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: pattern }).first();
  await expect(toast).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  return (await toast.textContent()) ?? "";
}

function kpi(page: Page, label: string) {
  return page.getByText(label, { exact: true }).locator("xpath=following-sibling::span");
}

test.describe.configure({ mode: "serial" });

test.describe("07 #3 : carte « Temps et taux horaire »", () => {
  test.use({ storageState: storageStatePath("owner") });

  test("07-3 : owner édite le taux, member en lecture seule, KPI facturables et non facturables", async ({ page, browser }) => {
    const owner = await apiAs("owner");
    const project = await createProject(owner, { title: uniqueTitle("Taux horaire"), budgetUnitPrice: 100 });
    await addApprovedTime(owner, project.id, [
      ...TIME_ENTRIES,
      { date: "2026-03-11", minutes: 30, description: "Échange interne", billable: false },
    ]);

    // Owner, taux non défini : champ éditable, bouton inactif tant que la valeur est inchangée, bandeau d'alerte.
    await page.goto(`/projects/${project.id}`);
    await expect(page.getByRole("heading", { name: "Temps et taux horaire" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const rateInput = page.locator("#project-hourly-rate");
    const save = page.getByRole("button", { name: "Enregistrer le taux" });
    await expect(rateInput).toBeEditable();
    await expect(save).toBeDisabled();
    await expect(page.getByRole("status").filter({ hasText: "Taux horaire non défini" })).toContainText(
      "Renseignez-le ci-dessus : les saisies non facturées à 0 € seront mises à jour.",
    );
    await expect(kpi(page, "Heures facturables")).toHaveText("3,5 h", { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(kpi(page, "Heures non facturables")).toHaveText("0,5 h");
    await expect(page.getByText("Valeur facturable", { exact: true })).toBeVisible();
    await expect(page.getByText("Valeur non facturable", { exact: true })).toBeVisible();
    await shotRef(page, "07-3", "owner-taux-non-defini");

    // Member : lecture seule, aucune action d'édition, mention du propriétaire.
    const memberContext = await browser.newContext({ storageState: storageStatePath("member") });
    const memberPage = await memberContext.newPage();
    await memberPage.goto(`/projects/${project.id}`);
    await expect(memberPage.getByRole("heading", { name: "Temps et taux horaire" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(memberPage.getByText("Non défini", { exact: true })).toBeVisible();
    await expect(memberPage.getByText("Modifiable par le propriétaire de l'organisation.")).toBeVisible();
    await expect(memberPage.locator("#project-hourly-rate")).toHaveCount(0);
    await expect(memberPage.getByRole("button", { name: "Enregistrer le taux" })).toHaveCount(0);
    await expect(memberPage.getByRole("status").filter({ hasText: "Taux horaire non défini" })).toContainText(
      "Le propriétaire de l'organisation peut le définir.",
    );
    await expect(kpi(memberPage, "Heures facturables")).toHaveText("3,5 h", { timeout: SLOW_UI_TIMEOUT_MS });
    await shotRef(memberPage, "07-3", "member-lecture-seule");

    // Owner : saisie, bouton actif, message de succès, bandeau retiré.
    await rateInput.fill("85");
    await expect(save).toBeEnabled();
    await save.click();
    await toastText(page, /Taux horaire enregistré\./);
    await expect(page.getByRole("status").filter({ hasText: "Taux horaire non défini" })).toHaveCount(0);
    await expect(save).toBeDisabled();
    await shotRef(page, "07-3", "owner-taux-enregistre");

    await memberPage.reload();
    await expect(memberPage.getByText(/85,00\s€ \/ h/)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(memberPage.getByRole("status").filter({ hasText: "Taux horaire non défini" })).toHaveCount(0);
    await shotRef(memberPage, "07-3", "member-taux-affiche");
    await memberContext.close();
    await owner.dispose();
  });
});

interface CsvRow {
  fields: string[];
  line: string;
}

/** Télécharge le CSV de temps via l'onglet Exports de /profitability (owner) et le range dans e2e/artifacts/uat. */
async function downloadTimeCsv(page: Page, name: string): Promise<{ bytes: Buffer; rows: CsvRow[] }> {
  await page.goto(`/profitability?tab=exports&period=custom&from=${CSV_FROM}&to=${CSV_TO}`);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Télécharger le temps" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`temps_${CSV_FROM}_${CSV_TO}.csv`);
  const path = await file.path();
  const bytes = readFileSync(path);
  mkdirSync(CSV_DIR, { recursive: true });
  writeFileSync(resolve(CSV_DIR, `07-7-${name}.csv`), bytes);
  const text = bytes.toString("utf8").replace(/^﻿/, "");
  const rows = text
    .split("\r\n")
    .filter((line) => line !== "")
    .map((line) => ({ line, fields: line.split(";") }));
  return { bytes, rows };
}

test.describe("07 #7 : badges de facturation et export CSV", () => {
  test.use({ storageState: storageStatePath("owner") });

  test("07-7 : badges En brouillon / Facturé / retour après avoir, colonne statut du CSV (BOM, ;, virgule, accents)", async ({
    page,
  }) => {
    const owner = await apiAs("owner");
    const title = uniqueTitle("Saisies facturées été");
    const project = await createProject(owner, { title, budgetUnitPrice: 100, hourlyRate: "80.00" });
    // Descriptions propres au scénario : la semaine affichée contient aussi les saisies des autres scénarios.
    const entries = TIME_ENTRIES.map((e) => ({ ...e, description: uniqueTitle(e.description) }));
    const timeIds = await addApprovedTime(owner, project.id, entries);
    const rowsOf = (all: CsvRow[]): CsvRow[] => all.filter((row) => row.fields[2] === title);
    const listUrl = `/time?tab=list&week=${WEEK_MONDAY}`;
    const entryRow = (description: string) => page.getByRole("row", { name: new RegExp(description) });

    // Saisies approuvées, non facturées.
    await page.goto(listUrl);
    for (const entry of entries) {
      await expect(entryRow(entry.description).getByText("Approuvé", { exact: true })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    }
    await shotRef(page, "07-7", "saisies-approuvees");

    // Brouillon de facture : « En brouillon » (saisie verrouillée), CSV « En brouillon ».
    const draft = await createDraft(owner, { projectId: project.id, timeEntryIds: timeIds });
    await page.goto(listUrl);
    for (const entry of entries) {
      await expect(entryRow(entry.description).getByText("En brouillon", { exact: true })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    }
    await shotRef(page, "07-7", "badge-en-brouillon");
    const draftCsv = await downloadTimeCsv(page, "brouillon");
    expect([...draftCsv.bytes.subarray(0, BOM.length)]).toEqual(BOM);
    const header = draftCsv.rows[0].fields;
    expect(header).toEqual(["Date", "Membre", "Projet", "Tâche", "Durée (h)", "Taux horaire", "Montant", "Facturable", "Statut facturation"]);
    const draftRows = rowsOf(draftCsv.rows);
    expect(draftRows).toHaveLength(entries.length);
    for (const row of draftRows) {
      expect(row.fields).toHaveLength(CSV_COLUMNS);
      expect(row.fields[STATUS_COLUMN]).toBe("En brouillon");
      // Décimales à virgule, aucun point décimal, dates JJ/MM/AAAA.
      for (const column of [HOURS_COLUMN, RATE_COLUMN, AMOUNT_COLUMN]) expect(row.fields[column]).toMatch(/^\d+,\d+$/);
      expect(row.fields[0]).toMatch(/^\d{2}\/\d{2}\/2026$/);
    }
    expect(draftRows.map((r) => r.fields[HOURS_COLUMN])).toEqual(["2,00", "1,50"]);
    expect(draftRows.map((r) => r.fields[AMOUNT_COLUMN])).toEqual(["160,00", "120,00"]);

    // Facture émise : « Facturé » partout.
    await issueInvoice(owner, draft.id);
    await page.goto(listUrl);
    for (const entry of entries) {
      await expect(entryRow(entry.description).getByText("Facturé", { exact: true })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    }
    await shotRef(page, "07-7", "badge-facture");
    const issuedCsv = await downloadTimeCsv(page, "emise");
    expect([...issuedCsv.bytes.subarray(0, BOM.length)]).toEqual(BOM);
    expect(rowsOf(issuedCsv.rows).map((r) => r.fields[STATUS_COLUMN])).toEqual(["Facturé", "Facturé"]);

    // Avoir : les saisies redeviennent non facturées (badge de statut d'origine, CSV « Non facturé »).
    await createCreditNote(owner, draft.id);
    await page.goto(listUrl);
    for (const entry of entries) {
      await expect(entryRow(entry.description).getByText("Approuvé", { exact: true })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    }
    await shotRef(page, "07-7", "retour-apres-avoir");
    const creditCsv = await downloadTimeCsv(page, "apres-avoir");
    expect(rowsOf(creditCsv.rows).map((r) => r.fields[STATUS_COLUMN])).toEqual(["Non facturé", "Non facturé"]);
    // Accents intacts : titre du projet (« été ») et en-têtes (« Tâche », « Durée »).
    expect(creditCsv.bytes.toString("utf8")).toContain(title);
    expect(creditCsv.bytes.toString("utf8")).toContain("Tâche;Durée (h)");
    await owner.dispose();
  });
});
