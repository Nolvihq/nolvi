import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { availableDepositRefs, createCreditNote, createDraft, createProject, issueInvoice, uniqueTitle } from "../fixtures/composition-data";
import {
  addTimeBy,
  apiAs,
  getProjectProfitability,
  invoiceBudget,
  putMemberProfile,
} from "../fixtures/profitability-data";
import { seed, storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";

// UAT v1.2 04 #5 (contenu des deux CSV : l'ouverture dans Excel FR reste humaine, plan 01-20), #6 (carte rentabilité de
// la fiche projet, owner) et #7 (membre réel : « Réservé au propriétaire », aucune carte, deux contextes navigateur).

const SLOW_UI_TIMEOUT_MS = 15_000;
const EM_DASH = "—";
const CSV_DIR = resolve(__dirname, "../artifacts/uat");
const BOM = [0xef, 0xbb, 0xbf];
const EUR = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const norm = (text: string | null): string => (text ?? "").replace(/[\s  ]+/g, " ").trim();
const eur = (amount: string): string => norm(EUR.format(Number(amount)));
const PCT = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const pct = (value: string): string => `${PCT.format(Number(value))} %`;

const INVOICE_HEADERS = ["Numéro", "Type", "Date d'émission", "Client", "Montant HT", "TVA", "TTC", "Statut", "Facture corrigée"];
const TIME_HEADERS = ["Date", "Membre", "Projet", "Tâche", "Durée (h)", "Taux horaire", "Montant", "Facturable", "Statut facturation"];
const DECIMAL_FR = /^-?\d+,\d{2}$/;
const DATE_FR = /^\d{2}\/\d{2}\/\d{4}$/;
const TIME_WINDOW = { from: "2026-04-01", to: "2026-04-30" };
const MEMBER_COST = 30;

interface CsvFile {
  bytes: Buffer;
  text: string;
  rows: string[][];
  filename: string;
}

function parisToday(): { year: number; month: number; day: number } {
  const [year, month, day] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date())
    .split("-")
    .map(Number);
  return { year, month, day };
}

const pad = (n: number): string => String(n).padStart(2, "0");

/** Fenêtre du mois courant (fuseau Europe/Paris) : contient les factures émises par le scénario. */
function currentMonthWindow(): { from: string; to: string; todayFr: string } {
  const { year, month, day } = parisToday();
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-${pad(last)}`, todayFr: `${pad(day)}/${pad(month)}/${year}` };
}

/** Clique le bouton d'export de l'onglet Exports, lit le fichier téléchargé et le range dans e2e/artifacts/uat. */
async function downloadCsv(page: Page, window: { from: string; to: string }, button: string, saveAs: string): Promise<CsvFile> {
  await page.goto(`/profitability?tab=exports&period=custom&from=${window.from}&to=${window.to}`);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: button }).click();
  const file = await download;
  const bytes = readFileSync(await file.path());
  mkdirSync(CSV_DIR, { recursive: true });
  writeFileSync(resolve(CSV_DIR, saveAs), bytes);
  const text = bytes.toString("utf8").replace(/^﻿/, "");
  return {
    bytes,
    text,
    filename: file.suggestedFilename(),
    rows: text
      .split("\r\n")
      .filter((line) => line !== "")
      .map((line) => line.split(";")),
  };
}

function section(page: Page, heading: string): Locator {
  return page.locator("section").filter({ has: page.getByRole("heading", { name: heading, exact: true }) });
}

function kpi(card: Locator, label: string): Locator {
  return card.getByText(label, { exact: true }).locator("xpath=following-sibling::span").first();
}

test.describe.configure({ mode: "serial" });

test.describe("04 #5 : contenu des exports CSV", () => {
  test.use({ storageState: storageStatePath("owner") });

  test("04-5 : CSV factures (BOM, ;, virgule, accents, avoir négatif) et CSV temps (sans coût interne)", async ({ page }) => {
    const owner = await apiAs("owner");
    const member = await apiAs("member");
    const memberId = seed().users.member.userId;
    const month = currentMonthWindow();

    // Données : une facture, son avoir (négatif), un projet « été » avec temps de l'owner et du member (coût interne 30 €/h).
    const draft = await createDraft(owner, {
      freeLines: [{ description: "Développement été", quantity: "2", unitPrice: "50", vatRate: 0.2 }],
    });
    const invoice = await issueInvoice(owner, draft.id);
    await createCreditNote(owner, invoice.id);
    const title = uniqueTitle("Refonte été");
    const project = await createProject(owner, { title, budgetUnitPrice: 100, hourlyRate: "80.00" });
    await putMemberProfile(owner, memberId, { costRate: MEMBER_COST });
    try {
      await addTimeBy(owner, owner, project.id, [
        { date: "2026-04-14", minutes: 120, description: uniqueTitle("Cadrage") },
        { date: "2026-04-14", minutes: 90, description: uniqueTitle("Maquettes") },
      ]);
      await addTimeBy(member, owner, project.id, [{ date: "2026-04-15", minutes: 60, description: uniqueTitle("Intégration") }]);
    } finally {
      await putMemberProfile(owner, memberId, { costRate: null });
    }

    // CSV des factures.
    const invoices = await downloadCsv(page, month, "Télécharger les factures", "04-5-factures.csv");
    expect(invoices.filename).toBe(`factures_${month.from}_${month.to}.csv`);
    expect([...invoices.bytes.subarray(0, BOM.length)]).toEqual(BOM);
    expect(invoices.text.endsWith("\r\n")).toBe(false);
    expect(invoices.rows[0]).toEqual(INVOICE_HEADERS);
    const mine = invoices.rows.filter((row) => row[0] === invoice.number || row[8] === invoice.number);
    expect(mine).toHaveLength(2);
    const [issued, credit] = mine;
    for (const row of mine) {
      expect(row).toHaveLength(INVOICE_HEADERS.length);
      expect(row[2]).toMatch(DATE_FR);
      expect(row[2]).toBe(month.todayFr);
      for (const column of [4, 5, 6]) expect(row[column]).toMatch(DECIMAL_FR);
    }
    expect(issued[0]).toBe(invoice.number);
    expect(issued[7]).toBe("Émise");
    expect(issued[4]).toBe("100,00");
    // Avoir : montants négatifs et toujours numériques (pas d'apostrophe de neutralisation), facture corrigée renseignée.
    expect(credit[8]).toBe(invoice.number);
    for (const column of [4, 5, 6]) expect(credit[column]).toBe(`-${issued[column]}`);
    expect(invoices.text).not.toMatch(/\d\.\d{2}(;|\r)/);
    expect(invoices.text).not.toContain("'-");
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: `Fichier téléchargé : ${invoices.filename}` }).first()).toBeVisible();
    await shotRef(page, "04-5", "export-factures");

    // CSV du temps : en-têtes, accents, décimales, aucune trace du coût interne.
    const time = await downloadCsv(page, TIME_WINDOW, "Télécharger le temps", "04-5-temps.csv");
    expect(time.filename).toBe(`temps_${TIME_WINDOW.from}_${TIME_WINDOW.to}.csv`);
    expect([...time.bytes.subarray(0, BOM.length)]).toEqual(BOM);
    expect(time.rows[0]).toEqual(TIME_HEADERS);
    expect(time.text).toContain("Tâche;Durée (h)");
    expect(time.text).toContain(title);
    const entries = time.rows.filter((row) => row[2] === title);
    expect(entries.map((row) => [row[0], row[1], row[4], row[5], row[6], row[7], row[8]])).toEqual([
      ["14/04/2026", "uat-owner", "2,00", "80,00", "160,00", "Oui", "Non facturé"],
      ["14/04/2026", "uat-owner", "1,50", "80,00", "120,00", "Oui", "Non facturé"],
      ["15/04/2026", "uat-member", "1,00", "80,00", "80,00", "Oui", "Non facturé"],
    ]);
    for (const row of entries) expect(row).toHaveLength(TIME_HEADERS.length);
    // Le coût interne (30 €/h du member) n'apparaît ni en colonne ni dans les valeurs : 1 h x 30 = 30,00 absent du projet.
    expect(time.rows[0].join(";")).not.toMatch(/co[uû]t/i);
    expect(entries.flat()).not.toContain("30,00");
    expect(entries.flat()).not.toContain("30");
    await shotRef(page, "04-5", "export-temps");

    // Fenêtre sans ligne : en-têtes seuls (aucune ligne vide) et information à l'écran.
    const empty = await downloadCsv(page, { from: "2020-01-01", to: "2020-01-31" }, "Télécharger les factures", "04-5-factures-vide.csv");
    expect([...empty.bytes.subarray(0, BOM.length)]).toEqual(BOM);
    expect(empty.rows).toEqual([INVOICE_HEADERS]);
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Aucune ligne sur cette période" }).first()).toBeVisible();
    await owner.dispose();
    await member.dispose();
  });
});

test.describe("04 #6 : carte rentabilité de la fiche projet (owner)", () => {
  test.use({ storageState: storageStatePath("owner") });

  test("04-6 : carte entre le budget figé et les paiements, marges au taux de coût, coût partiel signalé", async ({ page }) => {
    const owner = await apiAs("owner");
    const member = await apiAs("member");
    const memberId = seed().users.member.userId;
    const title = uniqueTitle("Carte rentabilité");
    const project = await createProject(owner, {
      title,
      budgetUnitPrice: 100,
      hourlyRate: "80.00",
      deposits: [{ kind: "DEPOSIT", amountCents: 3000 }],
    });
    // Coût interne connu : 2 h du member à 30 €/h = 60 € de coût, 160 € de valeur du temps au taux facturé.
    await putMemberProfile(owner, memberId, { costRate: MEMBER_COST });
    try {
      await addTimeBy(member, owner, project.id, [{ date: "2026-04-16", minutes: 120, description: uniqueTitle("Atelier") }]);
    } finally {
      await putMemberProfile(owner, memberId, { costRate: null });
    }
    await invoiceBudget(owner, project.id);
    const figures = await getProjectProfitability(owner, project.id);
    // Le budget de 100 € HT est facturé sans reprise (D-09 : l'acompte n'est plus déduit d'office) : facturé 100 € HT,
    // marge réalisée 40 €. L'acompte historique de 30 € TTC n'est jamais compté en plus (D-15).
    // Le harnais marque cet acompte comme la migration (legacyUninvoiced, sans legacySweptAt) : la garde CR-01 ne le vise
    // pas (A-2 révisée le 2026-11-20, G-03-1), le budget s'émet donc sans reprise.
    expect(figures).toMatchObject({ cost: "60.00", invoiced: "100.00", marginRealized: "40.00", marginPlanned: "40.00" });

    await page.goto(`/projects/${project.id}`);
    const card = section(page, "Rentabilité");
    await expect(card).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(kpi(card, "Budget signé HT")).toHaveText(eur(figures.budgeted ?? "0"));
    await expect(kpi(card, "Coût réel")).toHaveText(eur("60"));
    await expect(kpi(card, "Facturé HT")).toHaveText(eur(figures.invoiced));
    const realized = kpi(card, "Marge réalisée");
    await expect(realized).toHaveText(eur(figures.marginRealized ?? ""));
    await expect(realized).toHaveClass(/text-green-700/);
    await expect(card).toContainText(pct(figures.marginRealizedPct ?? ""));
    await expect(card).toContainText(`Marge prévue : ${eur(figures.marginPlanned ?? "")} (${pct(figures.marginPlannedPct ?? "")})`);
    await expect(card).toContainText(`Valeur du temps au taux facturé : ${eur("160")} (hors coût interne)`);

    // Position : entre « Budget figé » / « Temps et taux horaire » et « Paiements ».
    const top = async (locator: Locator): Promise<number> => (await locator.boundingBox())!.y;
    const budget = await top(page.getByText(/^Budget figé :/));
    const cardTop = await top(card);
    const payments = await top(page.getByRole("heading", { name: "Paiements", exact: true }));
    expect(budget).toBeLessThan(cardTop);
    expect(cardTop).toBeLessThan(payments);
    await shotRef(page, "04-6", "carte-rentabilite");

    // Coût partiel (D-06) : une saisie de l'owner sans coût interne rend coût et marges indisponibles.
    await addTimeBy(owner, owner, project.id, [{ date: "2026-04-17", minutes: 60, description: uniqueTitle("Suivi") }]);
    await page.reload();
    await expect(card.getByText(/1 h sans coût interne : marge indisponible\./)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(kpi(card, "Coût réel")).toHaveText(EM_DASH);
    await expect(kpi(card, "Marge réalisée")).toHaveText(EM_DASH);
    await expect(card).toContainText(`Marge prévue : ${EM_DASH}`);
    await expect(card.getByRole("link", { name: "Renseigner les coûts" })).toHaveAttribute("href", "/profitability?tab=team");
    await shotRef(page, "04-6", "cout-partiel");
    await owner.dispose();
    await member.dispose();
  });
});

test.describe("04 #6 bis : budget facturé avec reprise d'acompte", () => {
  test.use({ storageState: storageStatePath("owner") });

  test("04-6 : facture nette de 75 € HT, facturé du projet inchangé à 100 € HT (D-15, pas de double comptage)", async () => {
    const owner = await apiAs("owner");
    const project = await createProject(owner, {
      title: uniqueTitle("Reprise rentabilité"),
      budgetUnitPrice: 100,
      hourlyRate: "80.00",
      deposits: [{ kind: "DEPOSIT", amountCents: 3000 }],
    });
    const refs = await availableDepositRefs(owner, project.id);
    expect(refs).toHaveLength(1);
    const draft = await createDraft(owner, { projectId: project.id, budgetLines: true, depositRefs: refs });
    const issued = await issueInvoice(owner, draft.id);
    // L'acompte de 30 € TTC (25 € HT) est repris : la facture nette vaut 75 € HT, le facturé du projet reste le budget.
    const invoice = (await (await owner.get(`/api/invoices/${issued.id}`)).json()) as { htTotal: string };
    expect(Number(invoice.htTotal)).toBe(75);
    expect(await getProjectProfitability(owner, project.id)).toMatchObject({ invoiced: "100.00" });
    await owner.dispose();
  });
});

test.describe("04 #7 : membre réel de la même organisation", () => {
  test("04-7 : « Réservé au propriétaire » et fiche projet sans carte (deux contextes), 403 serveur", async ({ browser }) => {
    const owner = await apiAs("owner");
    const title = uniqueTitle("Accès rentabilité");
    const project = await createProject(owner, {
      title,
      budgetUnitPrice: 100,
      hourlyRate: "80.00",
      deposits: [{ kind: "DEPOSIT", amountCents: 3000 }],
    });
    await invoiceBudget(owner, project.id);

    const ownerContext = await browser.newContext({ storageState: storageStatePath("owner") });
    const memberContext = await browser.newContext({ storageState: storageStatePath("member") });
    try {
      const ownerPage = await ownerContext.newPage();
      const memberPage = await memberContext.newPage();

      // Page /profitability : l'entrée de menu reste visible, le contenu est remplacé par un état cadenas.
      await memberPage.goto("/profitability");
      await expect(memberPage.getByRole("heading", { name: "Rentabilité", level: 1 })).toBeVisible();
      await expect(memberPage.getByRole("heading", { name: "Réservé au propriétaire" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      await expect(memberPage.getByText("Seul le propriétaire de l'organisation peut consulter la rentabilité et les exports.")).toBeVisible();
      await expect(memberPage.getByRole("tab")).toHaveCount(0);
      await expect(memberPage.getByRole("link", { name: "Rentabilité" })).toBeVisible();
      await expect(memberPage.getByText("Facturé HT")).toHaveCount(0);
      await shotRef(memberPage, "04-7", "page-reservee");

      // Liens directs : Projets et Équipe chargent des données (403 -> état cadenas). Exports n'en charge pas à
      // l'ouverture (backlog 01-19) : le premier téléchargement reçoit le 403 et bascule sur le même état, sans fichier.
      for (const tab of ["projects", "team"]) {
        await memberPage.goto(`/profitability?tab=${tab}`);
        await expect(memberPage.getByRole("heading", { name: "Réservé au propriétaire" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      }
      await memberPage.goto("/profitability?tab=exports");
      let downloaded = false;
      memberPage.on("download", () => {
        downloaded = true;
      });
      await memberPage.getByRole("button", { name: "Télécharger les factures" }).click();
      await expect(memberPage.getByRole("heading", { name: "Réservé au propriétaire" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      await expect(memberPage.getByRole("button", { name: /Télécharger/ })).toHaveCount(0);
      expect(downloaded).toBe(false);

      // Fiche projet : l'owner voit la carte, le member non, sans trou de mise en page.
      await ownerPage.goto(`/projects/${project.id}`);
      await expect(section(ownerPage, "Rentabilité")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      await memberPage.goto(`/projects/${project.id}`);
      await expect(memberPage.getByRole("heading", { name: "Temps et taux horaire" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      const payments = memberPage.getByRole("heading", { name: "Paiements", exact: true });
      await expect(payments).toBeVisible();
      await expect(memberPage.getByRole("heading", { name: "Rentabilité", exact: true })).toHaveCount(0);
      await expect(memberPage.getByText("Valeur du temps au taux facturé")).toHaveCount(0);
      await expect(memberPage.getByText("Impossible de charger la rentabilité.")).toHaveCount(0);
      await expect(memberPage.getByText("Réservé au propriétaire")).toHaveCount(0);
      // Pas de trou : les paiements suivent directement la carte « Temps et taux horaire » (marge de section 24 px).
      const timeCard = (await section(memberPage, "Temps et taux horaire").boundingBox())!;
      const paymentsBox = (await payments.boundingBox())!;
      const gap = paymentsBox.y - (timeCard.y + timeCard.height);
      expect(gap).toBeLessThan(80);
      const ownerTimeCard = (await section(ownerPage, "Temps et taux horaire").boundingBox())!;
      const ownerCard = (await section(ownerPage, "Rentabilité").boundingBox())!;
      expect(ownerCard.y).toBeGreaterThan(ownerTimeCard.y);
      await shotRef(memberPage, "04-7", "fiche-projet-sans-carte");
      await shotRef(ownerPage, "04-7", "fiche-projet-owner");
    } finally {
      await ownerContext.close();
      await memberContext.close();
    }

    // Le serveur est l'autorité (T-01-65) : member et viewer reçoivent 403 sur toutes les routes de rentabilité.
    const window = "from=2026-04-01&to=2026-04-30";
    for (const role of ["member", "viewer"] as const) {
      const api = await apiAs(role);
      const memberId = seed().users.member.userId;
      for (const path of [
        "/api/profitability/projects",
        `/api/profitability/projects/${project.id}`,
        `/api/profitability/revenue?${window}`,
        `/api/profitability/occupancy?${window}`,
        `/api/profitability/exports/invoices.csv?${window}`,
        `/api/profitability/exports/time-entries.csv?${window}`,
      ]) {
        expect((await api.get(path)).status(), `${role} GET ${path}`).toBe(403);
      }
      const put = await api.put(`/api/profitability/members/${memberId}`, { data: { weeklyCapacityHours: 35, costRate: 1 } });
      expect(put.status(), `${role} PUT profil`).toBe(403);
      await api.dispose();
    }
    await owner.dispose();
  });
});
