import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  addApprovedTime,
  createCreditNote,
  createDraft,
  createProject,
  issueInvoice,
  uniqueTitle,
} from "../fixtures/composition-data";
import {
  apiAs,
  getMembers,
  getRevenue,
  invoiceBudget,
  putMemberProfile,
} from "../fixtures/profitability-data";
import { seed, storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";

// UAT v1.2 04 #1 (onglet CA), #2 (sélecteur de période), #3 (projet sans coût interne), #4 (profil d'équipe) et #8
// (projet facturé sans saisie). Les montants attendus viennent de l'API de rentabilité (le serveur somme, l'UI
// affiche) : les specs partagent une organisation et accumulent des factures. Le rendu visuel reste humain (01-20).

const SLOW_UI_TIMEOUT_MS = 15_000;
const EM_DASH = "—";
const PERIOD_LINE = /^Du (\d{2})\/(\d{2})\/(\d{4}) au (\d{2})\/(\d{2})\/(\d{4})$/;
const TOO_LONG_MESSAGE = "La période ne peut pas dépasser 12 mois.";
const INVERTED_MESSAGE = "La date de fin doit suivre la date de début.";
const MEMBER_NAME = "uat-member";
const EUR = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });

const norm = (text: string | null): string => (text ?? "").replace(/[\s  ]+/g, " ").trim();
const eur = (amount: string): string => norm(EUR.format(Number(amount)));

interface Ymd {
  year: number;
  month: number;
  day: number;
}

/** Date du jour dans le fuseau de l'organisation (Europe/Paris), comme le serveur. */
function parisToday(): Ymd {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date())
    .split("-")
    .map(Number);
  return { year: parts[0], month: parts[1], day: parts[2] };
}

const pad = (n: number): string => String(n).padStart(2, "0");
const fr = (d: Ymd): string => `${pad(d.day)}/${pad(d.month)}/${d.year}`;
const iso = (d: Ymd): string => `${d.year}-${pad(d.month)}-${pad(d.day)}`;
const lastDayOf = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

function previousMonth(today: Ymd): { from: Ymd; to: Ymd } {
  const year = today.month === 1 ? today.year - 1 : today.year;
  const month = today.month === 1 ? 12 : today.month - 1;
  return { from: { year, month, day: 1 }, to: { year, month, day: lastDayOf(year, month) } };
}

function previousQuarter(today: Ymd): { from: Ymd; to: Ymd } {
  const quarterStart = Math.floor((today.month - 1) / 3) * 3 + 1;
  const startMonth = quarterStart === 1 ? 10 : quarterStart - 3;
  const year = quarterStart === 1 ? today.year - 1 : today.year;
  const endMonth = startMonth + 2;
  return { from: { year, month: startMonth, day: 1 }, to: { year, month: endMonth, day: lastDayOf(year, endMonth) } };
}

async function periodWindow(page: Page): Promise<{ from: string; to: string; label: string }> {
  const line = page.getByText(PERIOD_LINE).first();
  await expect(line).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  const label = norm(await line.textContent());
  const [, d1, m1, y1, d2, m2, y2] = PERIOD_LINE.exec(label) ?? [];
  return { from: `${y1}-${m1}-${d1}`, to: `${y2}-${m2}-${d2}`, label };
}

async function pickPeriod(page: Page, optionName: string): Promise<void> {
  await page.getByRole("combobox", { name: "Période" }).click();
  await page.getByRole("option", { name: optionName }).click();
}

function kpiValue(page: Page, label: string): Locator {
  return page.locator("p").filter({ hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::p");
}

function projectRow(page: Page, title: string): Locator {
  return page.getByRole("row").filter({ hasText: title });
}

test.describe.configure({ mode: "serial" });
test.use({ storageState: storageStatePath("owner") });

test.describe("04 #1 : onglet CA", () => {
  test("04-1 : navigation, KPI, histogramme, légende, tooltip et tableau mensuel", async ({ page }) => {
    const owner = await apiAs("owner");
    // Une facture et un avoir du jour garantissent un mois d'activité et des totaux non nuls.
    const draft = await createDraft(owner, {
      freeLines: [{ description: "Prestation CA été", quantity: "2", unitPrice: "50", vatRate: 0.2 }],
    });
    const issued = await issueInvoice(owner, draft.id);
    await createCreditNote(owner, issued.id);
    const second = await createDraft(owner, {
      freeLines: [{ description: "Prestation CA suite", quantity: "1", unitPrice: "300", vatRate: 0.2 }],
    });
    await issueInvoice(owner, second.id);

    await page.goto("/");
    const links = await page.locator("nav a").allTextContents();
    expect(links.indexOf("Rentabilité")).toBeGreaterThan(links.indexOf("Projets"));
    await page.getByRole("link", { name: "Rentabilité" }).click();
    await expect(page).toHaveURL(/\/profitability$/);
    await expect(page.getByRole("heading", { name: "Rentabilité", level: 1 })).toBeVisible();

    const { from, to } = await periodWindow(page);
    const revenue = await getRevenue(owner, from, to);
    expect(revenue.hasActivity).toBe(true);

    // 2 cartes KPI, valeurs du serveur.
    await expect(kpiValue(page, "Facturé HT")).toHaveText(eur(revenue.totals.invoiced), { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(kpiValue(page, "Encaissé HT")).toHaveText(eur(revenue.totals.collected));
    await shotRef(page, "04-1", "onglet-ca");

    // Histogramme groupé : un groupe de barres par série, couleurs distinctes (Facturé foncé, Encaissé vert).
    const chart = page.getByRole("img", { name: "Chiffre d'affaires mensuel HT, facturé et encaissé" });
    await expect(chart).toBeVisible();
    await expect(chart.locator(".recharts-bar")).toHaveCount(2);
    await expect(chart.locator(".recharts-bar-rectangle").first()).toBeVisible();

    // Légende en bas du graphique, avec les deux séries et leurs pastilles.
    const legend = chart.locator(".recharts-legend-wrapper");
    await expect(legend).toContainText("Facturé");
    await expect(legend).toContainText("Encaissé");
    const chartBox = (await chart.boundingBox())!;
    const legendBox = (await legend.boundingBox())!;
    expect(legendBox.y + legendBox.height / 2).toBeGreaterThan(chartBox.y + chartBox.height / 2);
    // Couleurs calculées (oklch) ramenées en RGB par un canvas, lues par libellé de série.
    const colorOf = (label: string) =>
      legend
        .locator("div")
        .filter({ hasText: new RegExp(`^${label}$`) })
        .locator("span")
        .first()
        .evaluate((node) => {
          const context = document.createElement("canvas").getContext("2d")!;
          context.fillStyle = "#000";
          context.fillStyle = getComputedStyle(node).backgroundColor;
          context.fillRect(0, 0, 1, 1);
          return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
        });
    const invoicedColor = await colorOf("Facturé");
    const collectedColor = await colorOf("Encaissé");
    expect(invoicedColor).not.toEqual(collectedColor);
    const luminance = ([r, g, b]: number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    expect(luminance(invoicedColor)).toBeLessThan(110);
    expect(collectedColor[1]).toBeGreaterThan(collectedColor[0]);
    expect(collectedColor[1]).toBeGreaterThan(collectedColor[2]);

    // Tooltip au survol d'une barre : nom du mois en toutes lettres.
    const lastMonth = revenue.points[revenue.points.length - 1];
    const monthLong = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" }).format(
      new Date(`${lastMonth.month}-01T00:00:00Z`),
    );
    const bars = chart.locator(".recharts-bar-rectangle");
    const target = bars.nth((await bars.count()) - 1);
    const barBox = (await target.boundingBox())!;
    await page.mouse.move(barBox.x + barBox.width / 2, barBox.y + barBox.height / 2);
    const tooltip = page.locator(".recharts-tooltip-wrapper");
    await expect(tooltip).toContainText(monthLong);
    await expect(tooltip).toContainText(eur(lastMonth.invoiced));
    await shotRef(page, "04-1", "tooltip");

    // Tableau mensuel sous le graphique : une ligne par mois, montants du serveur.
    const table = page.getByRole("table");
    await expect(table.getByRole("row")).toHaveCount(revenue.points.length + 1);
    const monthRow = table.getByRole("row").filter({ hasText: monthLong });
    await expect(monthRow.getByRole("cell").nth(1)).toHaveText(eur(lastMonth.invoiced));
    await expect(monthRow.getByRole("cell").nth(2)).toHaveText(eur(lastMonth.collected));
    const tableBox = (await table.boundingBox())!;
    expect(tableBox.y).toBeGreaterThan(chartBox.y + chartBox.height);
    await shotRef(page, "04-1", "tableau-mensuel");
    await owner.dispose();
  });

  test("04-1 : un mois dont les avoirs dépassent les factures passe sous zéro (réponse simulée)", async ({ page }) => {
    // Un avoir est daté du jour de son émission : impossible de créer un mois net négatif par l'API. La réponse du
    // serveur est donc réécrite pour un mois ; le rendu du signe (barre, tooltip rouge, tableau) est ce qui est joué.
    await page.route("**/api/profitability/revenue*", async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { hasActivity: boolean; points: { invoiced: string; collected: string }[] };
      body.hasActivity = true;
      body.points[0] = { ...body.points[0], invoiced: "-250.00", collected: "0.00" };
      await route.fulfill({ response, json: body });
    });
    await page.goto("/profitability");
    const table = page.getByRole("table");
    await expect(table.getByRole("row").nth(1).getByRole("cell").nth(1)).toHaveText(eur("-250"), { timeout: SLOW_UI_TIMEOUT_MS });

    const chart = page.getByRole("img", { name: "Chiffre d'affaires mensuel HT, facturé et encaissé" });
    const zeroLine = (await chart.locator(".recharts-reference-line line").first().boundingBox())!;
    const firstBar = (await chart.locator(".recharts-bar-rectangle").first().boundingBox())!;
    // La barre négative part de la ligne zéro et descend dessous.
    expect(firstBar.y).toBeGreaterThanOrEqual(zeroLine.y - 1);
    await page.mouse.move(firstBar.x + firstBar.width / 2, firstBar.y + firstBar.height / 2);
    const negative = page.locator(".recharts-tooltip-wrapper").getByText(eur("-250"));
    await expect(negative).toBeVisible();
    await expect(negative).toHaveClass(/text-red-600/);
    await shotRef(page, "04-1", "mois-negatif");
  });
});

test.describe("04 #2 : sélecteur de période", () => {
  test("04-2 : raccourcis, plage > 12 mois bloquante, persistance au rechargement", async ({ page }) => {
    const today = parisToday();
    await page.goto("/profitability?tab=revenue");
    await page.getByRole("combobox", { name: "Période" }).click();
    for (const name of ["Mois précédent", "Trimestre précédent", "Année en cours", "Personnalisée…"]) {
      await expect(page.getByRole("option", { name })).toBeVisible();
    }
    await page.keyboard.press("Escape");

    // Raccourcis : fenêtres calculées en Europe/Paris, période écrite dans l'URL.
    const previous = previousMonth(today);
    await pickPeriod(page, "Mois précédent");
    await expect(page.getByText(`Du ${fr(previous.from)} au ${fr(previous.to)}`).first()).toBeVisible();
    await expect(page).toHaveURL(/period=prevMonth/);
    const quarter = previousQuarter(today);
    await pickPeriod(page, "Trimestre précédent");
    await expect(page.getByText(`Du ${fr(quarter.from)} au ${fr(quarter.to)}`).first()).toBeVisible();
    await pickPeriod(page, "Année en cours");
    await expect(page.getByText(`Du 01/01/${today.year} au ${fr(today)}`).first()).toBeVisible();
    await shotRef(page, "04-2", "raccourcis");

    // Personnalisée : dates pré-remplies avec la fenêtre courante.
    await pickPeriod(page, "Personnalisée…");
    const from = page.getByLabel("Du", { exact: true });
    const to = page.getByLabel("Au", { exact: true });
    await expect(from).toHaveValue(`${today.year}-01-01`);
    await expect(to).toHaveValue(iso(today));

    // Plage de 21 mois : message rouge, plus de données, exports désactivés avec la raison affichée.
    await from.fill("2025-01-01");
    await to.fill("2026-10-01");
    const tooLong = page.getByRole("alert").filter({ hasText: TOO_LONG_MESSAGE });
    await expect(tooLong).toBeVisible();
    await expect(tooLong).toHaveClass(/text-red-600/);
    await page.getByRole("tab", { name: "Exports" }).click();
    await expect(page.getByRole("alert").filter({ hasText: TOO_LONG_MESSAGE })).toBeVisible();
    await expect(page.getByRole("button", { name: "Télécharger les factures" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Télécharger le temps" })).toBeDisabled();
    await shotRef(page, "04-2", "plus-de-12-mois");

    // Dates inversées : autre message, mêmes boutons désactivés.
    await from.fill("2026-06-01");
    await to.fill("2026-03-01");
    await expect(page.getByRole("alert").filter({ hasText: INVERTED_MESSAGE })).toBeVisible();
    await expect(page.getByRole("button", { name: "Télécharger les factures" })).toBeDisabled();

    // Plage valide : message retiré, boutons actifs.
    await from.fill("2026-01-01");
    await to.fill("2026-09-30");
    await expect(page.getByRole("alert").filter({ hasText: /12 mois|date de fin/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Télécharger les factures" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Télécharger le temps" })).toBeEnabled();

    // Rechargement : onglet et période conservés (URL).
    const url = page.url();
    await page.reload();
    expect(page.url()).toBe(url);
    await expect(page.getByRole("tab", { name: "Exports" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("combobox", { name: "Période" })).toContainText("Personnalisée");
    await expect(page.getByLabel("Du", { exact: true })).toHaveValue("2026-01-01");
    await expect(page.getByLabel("Au", { exact: true })).toHaveValue("2026-09-30");
    await expect(page.getByText("Du 01/01/2026 au 30/09/2026").first()).toBeVisible();
    await shotRef(page, "04-2", "apres-rechargement");

    // Un raccourci survit aussi au rechargement, sur l'onglet Équipe.
    await page.getByRole("tab", { name: "Équipe" }).click();
    await pickPeriod(page, "Trimestre précédent");
    await page.reload();
    await expect(page.getByRole("tab", { name: "Équipe" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText(`Du ${fr(quarter.from)} au ${fr(quarter.to)}`).first()).toBeVisible();
  });
});

test.describe("04 #3 et #8 : onglet Projets", () => {
  test("04-3 : projet avec un membre sans coût interne -> « — » et « X h sans coût interne »", async ({ page }) => {
    const owner = await apiAs("owner");
    // Aucun test ne renseigne le coût de l'owner : ses saisies restent sans coût interne.
    const ownerId = seed().users.owner.userId;
    const members = await getMembers(owner, "2026-01-01", "2026-12-31");
    expect(members.find((m) => m.userId === ownerId)?.costRate ?? null).toBeNull();

    const title = uniqueTitle("Sans coût interne");
    const project = await createProject(owner, { title, budgetUnitPrice: 100, hourlyRate: "80.00" });
    await addApprovedTime(owner, project.id, [
      { date: "2026-04-14", minutes: 120, description: uniqueTitle("Cadrage") },
      { date: "2026-04-15", minutes: 90, description: uniqueTitle("Maquettes") },
    ]);
    await invoiceBudget(owner, project.id);

    await page.goto("/profitability?tab=projects");
    const row = projectRow(page, title);
    await expect(row).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const cells = row.getByRole("cell");
    await expect(cells.nth(3)).toContainText(EM_DASH);
    const hint = cells.nth(3).getByText("3,5 h sans coût interne");
    await expect(hint).toBeVisible();
    await expect(hint).toHaveClass(/text-amber-700/);
    // Marge prévue et réalisée : « — », jamais un pourcentage fictif.
    await expect(cells.nth(5)).toHaveText(EM_DASH);
    await expect(cells.nth(6)).toHaveText(EM_DASH);
    await expect(row).not.toContainText("%");
    // Le coût partiel n'est jamais présenté comme un coût : aucun « 0,00 € » dans la colonne coût.
    await expect(cells.nth(3)).not.toContainText("0,00");
    await shotRef(page, "04-3", "projet-sans-cout");
    await owner.dispose();
  });

  test("04-8 : projet facturé sans aucune saisie -> « — » et « Aucun temps saisi » (plus de 100,0 %)", async ({ page }) => {
    const owner = await apiAs("owner");
    const title = uniqueTitle("Facturé sans saisie");
    const project = await createProject(owner, { title, budgetUnitPrice: 100 });
    await invoiceBudget(owner, project.id);

    await page.goto("/profitability?tab=projects");
    const row = projectRow(page, title);
    await expect(row).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const cells = row.getByRole("cell");
    await expect(cells.nth(3)).toContainText(EM_DASH);
    await expect(cells.nth(3)).toContainText("Aucun temps saisi");
    await expect(cells.nth(4)).toHaveText(eur("100"));
    await expect(cells.nth(5)).toHaveText(EM_DASH);
    await expect(cells.nth(6)).toHaveText(EM_DASH);
    await expect(row).not.toContainText("100,0 %");
    await expect(row).not.toContainText("%");
    await expect(row.locator(".text-green-700")).toHaveCount(0);
    await shotRef(page, "04-8", "facture-sans-saisie");
    await owner.dispose();
  });
});

test.describe("04 #4 : onglet Équipe, profil d'un membre", () => {
  test("04-4 : capacité 3,5 et coût 45,50 enregistrés, puis coût vidé -> badge « Non renseigné »", async ({ page }) => {
    const owner = await apiAs("owner");
    const memberId = seed().users.member.userId;
    await putMemberProfile(owner, memberId, { weeklyCapacityHours: 35, costRate: null });

    await page.goto("/profitability?tab=team");
    const row = page.getByRole("row").filter({ hasText: MEMBER_NAME });
    await expect(row).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(row.getByText("Non renseigné")).toBeVisible();
    await shotRef(page, "04-4", "avant");

    await row.getByRole("button", { name: `Modifier le profil de ${MEMBER_NAME}` }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: `Profil de ${MEMBER_NAME}` })).toBeVisible();
    const capacity = dialog.getByLabel("Capacité hebdomadaire (heures)");
    const cost = dialog.getByLabel("Coût horaire interne (€/h)");
    // Saisie avec la virgule décimale française, comme un utilisateur.
    await capacity.fill("");
    await capacity.pressSequentially("3,5");
    await cost.fill("");
    await cost.pressSequentially("45,50");
    await expect(capacity).toHaveValue(/^3[.,]5$/);
    await expect(cost).toHaveValue(/^45[.,]5(0)?$/);
    await shotRef(page, "04-4", "dialog-rempli");
    await dialog.getByRole("button", { name: "Enregistrer le profil" }).click();

    const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Profil enregistré." }).first();
    await expect(toast).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(dialog).toBeHidden();
    await expect(row.getByText(/^3,5 h\/sem$/)).toBeVisible();
    await expect(row.getByText(/^45,50\s€\/h$/)).toBeVisible();
    await expect(row.getByText("Non renseigné")).toHaveCount(0);
    const saved = (await getMembers(owner, "2026-01-01", "2026-12-31")).find((m) => m.userId === memberId);
    expect(Number(saved?.weeklyCapacityHours)).toBe(3.5);
    expect(Number(saved?.costRate)).toBe(45.5);
    await shotRef(page, "04-4", "enregistre");

    // Coût vidé : badge ambre « Non renseigné », la capacité reste.
    await row.getByRole("button", { name: `Modifier le profil de ${MEMBER_NAME}` }).click();
    await expect(dialog.getByLabel("Coût horaire interne (€/h)")).toHaveValue(/^45[.,]5(0)?$/);
    await dialog.getByLabel("Coût horaire interne (€/h)").fill("");
    await dialog.getByRole("button", { name: "Enregistrer le profil" }).click();
    await expect(dialog).toBeHidden({ timeout: SLOW_UI_TIMEOUT_MS });
    const badge = row.getByText("Non renseigné");
    await expect(badge).toBeVisible();
    await expect(badge).toHaveClass(/text-amber-700/);
    await expect(row.getByText(/^3,5 h\/sem$/)).toBeVisible();
    expect((await getMembers(owner, "2026-01-01", "2026-12-31")).find((m) => m.userId === memberId)?.costRate ?? null).toBeNull();
    await shotRef(page, "04-4", "cout-vide");
    await owner.dispose();
  });
});
