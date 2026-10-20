import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  addApprovedTime,
  apiAs,
  createDraft,
  createProject,
  issueInvoice,
  uniqueTitle,
  type ProjectRef,
} from "../fixtures/composition-data";
import { seed, storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";
import { createEntry, listEntries, submitEntry, timeApi } from "../fixtures/time-data";

// UAT v1.2 05 #1 (partie grille : états, DST, popover, verrous, clavier), 05 #3 (grille hebdomadaire : formats de durée,
// édition, soumission, réseau lent sans doublon), 05 #4 (saisie facturée en lecture seule) et 05 #5 (onglet « À approuver »,
// sélecteur de membre, viewer). Chaque scénario travaille sur sa propre semaine : les specs partagent une même
// organisation et l'owner y a déjà des saisies. Le rendu visuel reste un contrôle humain (plan 01-20).

const SLOW_UI_TIMEOUT_MS = 15_000;
const SLOW_NETWORK_TIMEOUT_MS = 45_000;
const SLOW_LATENCY_MS = 2_000;
const SLOW_THROUGHPUT_BPS = 50_000;
const MIN_SLOW_ROUNDTRIP_MS = 1_500;
const MINUTES_PER_HOUR = 60;
const HALF_HOUR = 30;
const DAYS_PER_WEEK = 7;
const MS_PER_DAY = 86_400_000;
const TIME_ENTRIES_URL = /\/api\/time-entries(\?|$)/;
const FORBIDDEN = 403;

function addDays(ymd: string, days: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

function dayFull(ymd: string): string {
  const date = new Date(`${ymd}T00:00:00Z`);
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("fr-FR", { ...options, timeZone: "UTC" }).format(date);
  return `${part({ weekday: "long" })} ${part({ day: "numeric" })} ${part({ month: "long" })}`;
}

const dateFr = (ymd: string): string => ymd.split("-").reverse().join("/");
const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Champ de durée d'une cellule (cellule vide ou à une seule saisie modifiable). */
function cellInput(page: Page, title: string, ymd: string): Locator {
  return page.getByLabel(`${title}, ${dayFull(ymd)} : durée`, { exact: true });
}

/** Bouton d'une cellule à popover (plusieurs saisies ou saisie verrouillée). */
function cellButton(page: Page, title: string, ymd: string): Locator {
  return page.getByRole("button", { name: new RegExp(`^${escapeRegex(title)}, ${escapeRegex(dayFull(ymd))} : `) });
}

async function openWeek(page: Page, monday: string, tab?: "list" | "approvals"): Promise<void> {
  const query = new URLSearchParams({ week: monday });
  if (tab) query.set("tab", tab);
  await page.goto(`/time?${query.toString()}`);
  await expect(page.getByRole("tab", { name: "Grille" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
}

async function toastText(page: Page, pattern: RegExp): Promise<Locator> {
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: pattern }).first();
  await expect(toast).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  return toast;
}

const weekTotal = (page: Page): Locator => page.locator("tfoot td").last();

test.describe.configure({ mode: "serial" });

test.describe("05 : grille hebdomadaire (owner)", () => {
  test.use({ storageState: storageStatePath("owner"), locale: "fr-FR", timezoneId: "Europe/Paris" });

  test("05-1 : états vide, chargement et erreur de la grille et de la liste (contrôle UI-SPEC 1)", async ({ page }) => {
    await openWeek(page, "2026-02-02");
    await expect(page.getByText("Aucune saisie cette semaine")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText("Ajoutez une ligne pour saisir votre temps, ou démarrez un chrono.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Ajouter une ligne" })).toBeVisible();
    await shotRef(page, "05-1", "grille-vide");
    await page.getByRole("tab", { name: "Liste" }).click();
    await expect(page.getByText("Démarrez un chrono ou saisissez votre temps dans la grille.")).toBeVisible();

    // Chargement : la réponse est retardée, les lignes squelette s'affichent puis l'état vide.
    await page.route(TIME_ENTRIES_URL, async (route) => {
      await new Promise((done) => setTimeout(done, SLOW_LATENCY_MS));
      await route.continue();
    });
    await page.goto("/time?week=2026-02-16");
    await expect(page.locator(".animate-pulse").first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await shotRef(page, "05-1", "grille-chargement");
    await expect(page.getByText("Aucune saisie cette semaine")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await page.unroute(TIME_ENTRIES_URL);

    // Erreur : la requête échoue, message et bouton de nouvel essai, puis retour à l'état vide.
    await page.route(TIME_ENTRIES_URL, (route) => route.abort());
    await page.goto("/time?week=2026-02-09");
    await expect(page.getByText("Impossible de charger le temps.")).toBeVisible({ timeout: SLOW_NETWORK_TIMEOUT_MS });
    await shotRef(page, "05-1", "grille-erreur");
    await page.unroute(TIME_ENTRIES_URL);
    await page.getByRole("button", { name: "Réessayer le chargement" }).click();
    await expect(page.getByText("Aucune saisie cette semaine")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  });

  test("05-1 : semaines des changements d'heure 2026-03-29 et 2026-10-25 = 7 jours distincts (contrôle UI-SPEC 12)", async ({ page }) => {
    const owner = await apiAs("owner");
    const project = await createProject(owner, { title: uniqueTitle("Grille DST"), budgetUnitPrice: 100 });
    const cases = [
      { now: "2026-03-29T09:00:00+02:00", monday: "2026-03-23", label: "Semaine du 23 au 29 mars 2026", nextLabel: "Semaine du 30 mars au 5 avr. 2026" },
      { now: "2026-10-25T09:00:00+01:00", monday: "2026-10-19", label: "Semaine du 19 au 25 octobre 2026", nextLabel: "Semaine du 26 oct. au 1 nov. 2026" },
    ];
    for (const c of cases) {
      for (let offset = 0; offset < DAYS_PER_WEEK; offset += 1) {
        await createEntry(owner, { projectId: project.id, date: addDays(c.monday, offset), minutes: MINUTES_PER_HOUR });
      }
    }
    await owner.dispose();

    for (const c of cases) {
      // L'horloge du navigateur est figée sur le dimanche du changement d'heure : la semaine courante est celle du DST.
      await page.clock.install({ time: new Date(c.now) });
      await page.goto("/time");
      await expect(page.getByText(c.label, { exact: true })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      const days = Array.from({ length: DAYS_PER_WEEK }, (_, offset) => addDays(c.monday, offset));
      const headers = page.getByRole("columnheader");
      await expect(headers).toHaveCount(DAYS_PER_WEEK + 2);
      const labels = await headers.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")));
      expect(labels.slice(1, 1 + DAYS_PER_WEEK)).toEqual(days.map(dayFull));
      expect(new Set(labels.slice(1, 1 + DAYS_PER_WEEK)).size).toBe(DAYS_PER_WEEK);
      // Le dimanche du changement d'heure est le jour courant (aria-current), aucune cellule dupliquée ou manquante.
      await expect(page.getByRole("columnheader", { name: dayFull(days[6]) })).toHaveAttribute("aria-current", "date");
      for (const day of days) {
        await expect(cellInput(page, project.title, day)).toHaveValue("1:00", { timeout: SLOW_UI_TIMEOUT_MS });
      }
      // Total de la ligne du projet (la semaine du 25 octobre contient aussi les saisies du chrono réel du jour).
      await expect(
        page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: new RegExp(escapeRegex(project.title)) }) }).getByRole("cell").last(),
      ).toHaveText("7:00");
      await shotRef(page, "05-1", `dst-${c.monday}`);

      await page.getByRole("button", { name: "Semaine suivante" }).click();
      await expect(page.getByText(c.nextLabel, { exact: true })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    }
  });

  test("05-1 : cellule multi-saisies, saisie verrouillée et clavier (contrôles UI-SPEC 6 et 11)", async ({ page }) => {
    const monday = "2026-04-06";
    const [mon, tue, wed] = [monday, addDays(monday, 1), addDays(monday, 2)];
    const owner = await apiAs("owner");
    const a = await createProject(owner, { title: uniqueTitle("Grille clavier A"), budgetUnitPrice: 100 });
    const b = await createProject(owner, { title: uniqueTitle("Grille clavier B"), budgetUnitPrice: 100 });
    await createEntry(owner, { projectId: a.id, date: mon, minutes: MINUTES_PER_HOUR, description: "Réunion" });
    await createEntry(owner, { projectId: a.id, date: mon, minutes: HALF_HOUR, description: "Revue" });
    await submitEntry(owner, await createEntry(owner, { projectId: a.id, date: tue, minutes: 45 }));
    await createEntry(owner, { projectId: a.id, date: wed, minutes: MINUTES_PER_HOUR });
    await createEntry(owner, { projectId: b.id, date: wed, minutes: HALF_HOUR });
    await owner.dispose();

    await openWeek(page, monday);
    // Multi-saisies : somme, compteur ×2 et popover sans fusion.
    const multi = cellButton(page, a.title, mon);
    await expect(multi).toContainText("1:30", { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(multi).toContainText("×2");
    await multi.click();
    const popover = page.getByRole("dialog");
    await expect(popover.getByText(`${a.title} — ${dayFull(mon)}`)).toBeVisible();
    await expect(popover.getByText("Ajouter une saisie")).toBeVisible();
    await expect(popover.locator("input[value='1:00'], input[value='0:30']").first()).toBeVisible();
    await shotRef(page, "05-1", "popover-multi-saisies");
    await page.keyboard.press("Escape");

    // Saisie soumise : cadenas, aucun champ éditable.
    const locked = cellButton(page, a.title, tue);
    await expect(locked).toContainText("0:45");
    await expect(locked.locator("svg.lucide-lock")).toBeVisible();
    await expect(cellInput(page, a.title, tue)).toHaveCount(0);
    await shotRef(page, "05-1", "cellule-verrouillee");

    // Clavier : flèches entre lignes, Échap restaure, aria-label des champs.
    const wedA = cellInput(page, a.title, wed);
    const wedB = cellInput(page, b.title, wed);
    await wedA.focus();
    await page.keyboard.press("ArrowDown");
    await expect(wedB).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(wedA).toBeFocused();
    await wedA.fill("5");
    await page.keyboard.press("Escape");
    await expect(wedA).toHaveValue("1:00");
    await expect(wedA).toHaveAttribute("aria-invalid", "false");
    await shotRef(page, "05-1", "clavier-grille");
  });

  test("05-3 : formats 1:30, 1h30, 1,5 et 1.5 acceptés, abc et 25 refusés sans requête, changement de semaine", async ({ page }) => {
    const monday = "2026-05-04";
    const days = Array.from({ length: DAYS_PER_WEEK }, (_, offset) => addDays(monday, offset));
    const owner = await apiAs("owner");
    const project = await createProject(owner, { title: uniqueTitle("Grille formats"), budgetUnitPrice: 100 });

    await openWeek(page, monday);
    await page.getByRole("button", { name: "Ajouter une ligne" }).click();
    await page.getByRole("table").getByRole("combobox", { name: "Projet" }).click();
    await page.getByRole("option", { name: project.title, exact: true }).click();
    await shotRef(page, "05-3", "ligne-ajoutee");

    const formats = ["1:30", "1h30", "1,5", "1.5"];
    for (const [index, text] of formats.entries()) {
      const input = cellInput(page, project.title, days[index]);
      await input.fill(text);
      await input.press("Enter");
      await expect(input).toHaveValue("1:30", { timeout: SLOW_UI_TIMEOUT_MS });
      await expect(input).toBeEnabled({ timeout: SLOW_UI_TIMEOUT_MS });
    }
    await expect(weekTotal(page)).toHaveText("6:00", { timeout: SLOW_UI_TIMEOUT_MS });
    const stored = (await listEntries(owner, days[0], days[6])).filter((entry) => entry.projectId === project.id);
    expect(stored.map((entry) => entry.durationMinutes)).toEqual([90, 90, 90, 90]);
    await shotRef(page, "05-3", "formats-acceptes");

    // Durées invalides : bordure rouge, message, aucune requête d'écriture.
    const writes: string[] = [];
    page.on("request", (request) => {
      if (TIME_ENTRIES_URL.test(request.url()) && request.method() !== "GET") writes.push(request.method());
    });
    const friday = cellInput(page, project.title, days[4]);
    await friday.fill("abc");
    await friday.press("Enter");
    await expect(friday).toHaveAttribute("aria-invalid", "true");
    await expect(friday).toHaveClass(/border-red-400/);
    await expect(page.getByRole("status").filter({ hasText: "Durée invalide. Saisissez par exemple 1:30, 1h30 ou 1,5." })).toBeVisible();
    await shotRef(page, "05-3", "duree-invalide");
    await friday.fill("25");
    await friday.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "Une saisie ne peut pas dépasser 24 h." })).toBeVisible();
    await friday.press("Escape");
    await expect(friday).toHaveValue("");
    await expect(friday).toHaveAttribute("aria-invalid", "false");
    expect(writes).toEqual([]);

    // Changement de semaine : libellé, numéro, retour à la semaine courante.
    await expect(page.getByText("Semaine du 4 au 10 mai 2026", { exact: true })).toBeVisible();
    await expect(page.getByText("S19", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Semaine suivante" }).click();
    await expect(page.getByText("Semaine du 11 au 17 mai 2026", { exact: true })).toBeVisible();
    await expect(page.getByText("Aucune saisie cette semaine")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await page.getByRole("button", { name: "Aujourd'hui" }).click();
    await expect(page).not.toHaveURL(/week=/);
    await page.getByRole("button", { name: "Semaine précédente" }).click();
    await expect(page).toHaveURL(/week=/);
    await owner.dispose();
  });

  test("05-3 : modifier, vider, Échap, blur, totaux et soumission de la semaine", async ({ page }) => {
    const monday = "2026-05-11";
    const [mon, tue, wed] = [monday, addDays(monday, 1), addDays(monday, 2)];
    const owner = await apiAs("owner");
    const a = await createProject(owner, { title: uniqueTitle("Grille édition A"), budgetUnitPrice: 100 });
    const b = await createProject(owner, { title: uniqueTitle("Grille édition B"), budgetUnitPrice: 100 });
    await createEntry(owner, { projectId: a.id, date: mon, minutes: MINUTES_PER_HOUR });
    await createEntry(owner, { projectId: a.id, date: tue, minutes: HALF_HOUR });
    await createEntry(owner, { projectId: b.id, date: mon, minutes: MINUTES_PER_HOUR });
    const minutesOf = async (projectId: string, day: string): Promise<number[]> =>
      (await listEntries(owner, monday, addDays(monday, 6))).filter((e) => e.projectId === projectId && e.date.startsWith(day)).map((e) => e.durationMinutes);

    await openWeek(page, monday);
    await expect(cellInput(page, a.title, mon)).toHaveValue("1:00", { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(weekTotal(page)).toHaveText("2:30");

    // Modifier avec Entrée.
    const monA = cellInput(page, a.title, mon);
    await monA.fill("2");
    await monA.press("Enter");
    await expect(monA).toHaveValue("2:00", { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(weekTotal(page)).toHaveText("3:30", { timeout: SLOW_UI_TIMEOUT_MS });
    expect(await minutesOf(a.id, mon)).toEqual([120]);

    // Échap restaure la valeur serveur sans requête.
    await monA.fill("9");
    await monA.press("Escape");
    await expect(monA).toHaveValue("2:00");
    expect(await minutesOf(a.id, mon)).toEqual([120]);

    // Modifier avec blur (clic ailleurs).
    await monA.fill("3");
    await page.getByRole("heading", { name: "Temps", exact: true }).click();
    await expect(monA).toHaveValue("3:00", { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(monA).toBeEnabled({ timeout: SLOW_UI_TIMEOUT_MS });
    expect(await minutesOf(a.id, mon)).toEqual([180]);

    // Vider une cellule supprime la saisie ; la ligne reste affichée.
    const tueA = cellInput(page, a.title, tue);
    await tueA.fill("");
    await tueA.press("Enter");
    await expect(tueA).toHaveValue("", { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(tueA).toBeEnabled({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect.poll(() => minutesOf(a.id, tue)).toEqual([]);
    await expect(weekTotal(page)).toHaveText("4:00", { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("rowheader", { name: new RegExp(escapeRegex(a.title)) })).toBeVisible();
    await shotRef(page, "05-3", "edition-totaux");

    // Soumettre la semaine : confirmation annulable, puis toast et verrouillage.
    await expect(page.getByText(/2 saisies en brouillon cette semaine · 4:00/)).toBeVisible();
    await page.getByRole("button", { name: "Soumettre la semaine" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByText("Soumettre la semaine ?")).toBeVisible();
    await expect(dialog.getByText(/2 saisies, soit 4:00, passeront en « Soumis »/)).toBeVisible();
    await shotRef(page, "05-3", "soumission-confirmation");
    await dialog.getByRole("button", { name: "Revenir à la grille" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await listEntries(owner, monday, addDays(monday, 6))).filter((e) => e.status === "DRAFT" && e.projectId === a.id)).toHaveLength(1);
    await page.getByRole("button", { name: "Soumettre la semaine" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Soumettre la semaine" }).click();
    await toastText(page, /2 saisies soumises pour approbation\./);
    await expect(cellInput(page, a.title, mon)).toHaveCount(0);
    await expect(cellButton(page, a.title, mon).locator("svg.lucide-lock")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("button", { name: "Soumettre la semaine" })).toBeDisabled();
    const submitted = (await listEntries(owner, monday, addDays(monday, 6))).filter((e) => e.projectId === a.id || e.projectId === b.id);
    expect(submitted.every((entry) => entry.status === "SUBMITTED")).toBe(true);
    expect(wed).toBe(addDays(monday, 2));
    await shotRef(page, "05-3", "semaine-soumise");
    await owner.dispose();
  });

  test("05-3 : réseau lent (CDP) puis rechargement : une seule saisie, cellule verrouillée pendant l'envoi", async ({ page }) => {
    const monday = "2026-05-18";
    const [mon, tue] = [monday, addDays(monday, 1)];
    const owner = await apiAs("owner");
    const project = await createProject(owner, { title: uniqueTitle("Grille réseau lent"), budgetUnitPrice: 100 });
    await createEntry(owner, { projectId: project.id, date: mon, minutes: MINUTES_PER_HOUR });

    await openWeek(page, monday);
    const cell = cellInput(page, project.title, tue);
    await expect(cell).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const posts: string[] = [];
    page.on("request", (request) => {
      if (TIME_ENTRIES_URL.test(request.url()) && request.method() === "POST") posts.push(request.url());
    });

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: SLOW_LATENCY_MS,
      downloadThroughput: SLOW_THROUGHPUT_BPS,
      uploadThroughput: SLOW_THROUGHPUT_BPS,
    });

    // Saisie rapide : double Entrée puis blur pendant l'envoi.
    await cell.fill("2");
    const startedAt = Date.now();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Temps", exact: true }).click();
    await expect(cell).toBeDisabled();
    await expect(cell).toHaveAttribute("aria-busy", "true");
    await shotRef(page, "05-3", "reseau-lent-envoi");
    await expect(cell).toBeEnabled({ timeout: SLOW_NETWORK_TIMEOUT_MS });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(MIN_SLOW_ROUNDTRIP_MS);
    await expect(cell).toHaveValue("2:00");

    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await page.reload();
    await expect(cellInput(page, project.title, tue)).toHaveValue("2:00", { timeout: SLOW_UI_TIMEOUT_MS });
    expect(posts).toHaveLength(1);
    const onTuesday = (await listEntries(owner, monday, addDays(monday, 6))).filter(
      (entry) => entry.projectId === project.id && entry.date.startsWith(tue),
    );
    expect(onTuesday).toHaveLength(1);
    await expect(weekTotal(page)).toHaveText("3:00");
    await shotRef(page, "05-3", "reseau-lent-sans-doublon");
    await owner.dispose();
  });

  test("05-4 : saisie facturée en lecture seule (Liste, cellule, popover) et refusée côté serveur", async ({ page }) => {
    const monday = "2026-05-25";
    const [mon, tue, wed] = [monday, addDays(monday, 1), addDays(monday, 2)];
    const owner = await apiAs("owner");
    const invoiced = await createProject(owner, { title: uniqueTitle("Grille facturée"), budgetUnitPrice: 100, hourlyRate: "80.00" });
    const drafted = await createProject(owner, { title: uniqueTitle("Grille en brouillon"), budgetUnitPrice: 100, hourlyRate: "80.00" });
    const ids = await addApprovedTime(owner, invoiced.id, [
      { date: mon, minutes: 120, description: "Facturée lundi" },
      { date: tue, minutes: MINUTES_PER_HOUR, description: "Facturée mardi" },
    ]);
    await issueInvoice(owner, (await createDraft(owner, { projectId: invoiced.id, timeEntryIds: ids })).id);
    const draftIds = await addApprovedTime(owner, drafted.id, [{ date: wed, minutes: HALF_HOUR, description: "Sous brouillon" }]);
    await createDraft(owner, { projectId: drafted.id, timeEntryIds: draftIds });

    // Liste : badge, cadenas, aucune action ni case à cocher.
    await openWeek(page, monday, "list");
    const row = page.getByRole("row").filter({ hasText: "Facturée lundi" });
    await expect(row).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(row.getByText("Facturé", { exact: true })).toBeVisible();
    await expect(row.locator("svg.lucide-lock").first()).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: "Sous brouillon" }).getByText("En brouillon", { exact: true })).toBeVisible();
    for (const name of ["Modifier la saisie", "Supprimer la saisie", "Soumettre la saisie"]) {
      await expect(row.getByRole("button", { name })).toHaveCount(0);
    }
    await expect(page.getByRole("row").filter({ hasText: invoiced.title }).getByRole("checkbox")).toHaveCount(0);
    await expect(page.getByRole("checkbox")).toHaveCount(1); // seule la case « Facturable » de la carte du chrono
    await shotRef(page, "05-4", "liste-facturee");

    // Liste grisée et non cliquable pendant le changement de semaine.
    await page.route(TIME_ENTRIES_URL, async (route) => {
      await new Promise((done) => setTimeout(done, SLOW_LATENCY_MS));
      await route.continue();
    });
    await page.getByRole("button", { name: "Semaine suivante" }).click();
    const busy = page.locator("table[aria-busy='true']");
    await expect(busy).toBeVisible();
    expect(await busy.evaluate((table) => table.closest(".pointer-events-none") !== null)).toBe(true);
    await shotRef(page, "05-4", "liste-grisee");
    await expect(page.locator("table[aria-busy='true']")).toHaveCount(0, { timeout: SLOW_UI_TIMEOUT_MS });
    await page.unroute(TIME_ENTRIES_URL);

    // Grille : cellule en bouton avec cadenas, popover sans champ ni action de modification.
    await openWeek(page, monday);
    const cell = cellButton(page, invoiced.title, mon);
    await expect(cell).toContainText("2:00", { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(cell.locator("svg.lucide-lock")).toBeVisible();
    await expect(cellInput(page, invoiced.title, mon)).toHaveCount(0);
    await cell.click();
    const popover = page.getByRole("dialog");
    await expect(popover.getByText("Facturé", { exact: true })).toBeVisible();
    await expect(popover.getByRole("img", { name: "Verrouillée : saisie facturée." })).toBeVisible();
    await expect(popover.getByRole("textbox")).toHaveCount(0);
    await expect(popover.getByRole("button", { name: /Modifier|Supprimer/ })).toHaveCount(0);
    await shotRef(page, "05-4", "popover-facturee");
    await page.keyboard.press("Escape");
    await expect(cellButton(page, drafted.title, wed).locator("svg.lucide-lock")).toBeVisible();

    // Serveur (T-01-62) : modification et suppression d'une saisie facturée refusées.
    const [locked] = (await listEntries(owner, monday, addDays(monday, 6))).filter((e) => e.id === ids[0]);
    expect(locked.invoicedAt).not.toBeNull();
    const patch = await owner.patch(`/api/time-entries/${ids[0]}`, { data: { durationMinutes: 15 } });
    expect(patch.status()).toBeGreaterThanOrEqual(400);
    const remove = await owner.delete(`/api/time-entries/${ids[0]}`);
    expect(remove.status()).toBeGreaterThanOrEqual(400);
    const after = (await listEntries(owner, monday, addDays(monday, 6))).filter((e) => e.id === ids[0]);
    expect(after[0].durationMinutes).toBe(120);
    await owner.dispose();
  });
});

test.describe("05 : approbations, membre consulté et rôles", () => {
  const monday = "2026-06-01";
  const days = Array.from({ length: 5 }, (_, offset) => addDays(monday, offset));

  test.use({ storageState: storageStatePath("owner"), locale: "fr-FR", timezoneId: "Europe/Paris" });

  let project: ProjectRef;
  const tag = Date.now().toString(36);
  const note = (name: string): string => `uat05-${tag}-${name}`;
  const ids: Record<string, string> = {};

  test.beforeAll(async () => {
    const owner = await apiAs("owner");
    project = await createProject(owner, { title: uniqueTitle("Grille approbation"), budgetUnitPrice: 100 });
    await owner.dispose();
    const member = await timeApi("member");
    const plan = [
      ["approuver", days[0], 60],
      ["rejeter", days[1], 90],
      ["lot-a", days[2], 30],
      ["lot-b", days[3], 45],
    ] as const;
    for (const [name, day, minutes] of plan) {
      ids[name] = await createEntry(member, { projectId: project.id, date: day, minutes, description: note(name) });
      await submitEntry(member, ids[name]);
    }
    await member.dispose();
  });

  const statusOf = async (name: string): Promise<string | undefined> => {
    const owner = await timeApi("owner");
    try {
      const all = await listEntries(owner, monday, addDays(monday, 6), seed().users.member.userId);
      return all.find((entry) => entry.id === ids[name])?.status;
    } finally {
      await owner.dispose();
    }
  };
  const approvalRow = (page: Page, name: string): Locator => page.getByRole("row").filter({ hasText: note(name) });

  test("05-5 : « À approuver » (owner) : unitaire, lot, « Garder en attente », échec partiel, état vide", async ({ page }) => {
    await openWeek(page, monday, "approvals");
    await expect(approvalRow(page, "approuver")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await shotRef(page, "05-5", "file-a-approuver");

    // Approbation et rejet unitaires.
    await approvalRow(page, "approuver").getByRole("button", { name: /^Approuver la saisie/ }).click();
    await toastText(page, /1 saisie approuvée\./);
    await expect(approvalRow(page, "approuver")).toHaveCount(0);
    expect(await statusOf("approuver")).toBe("APPROVED");
    await approvalRow(page, "rejeter").getByRole("button", { name: /^Rejeter la saisie/ }).click();
    await toastText(page, /1 saisie rejetée\./);
    expect(await statusOf("rejeter")).toBe("REJECTED");

    // Rejet par lot : dialogue, « Garder en attente » ne change rien et conserve la sélection.
    await approvalRow(page, "lot-a").getByRole("checkbox").check();
    await approvalRow(page, "lot-b").getByRole("checkbox").check();
    await expect(page.getByText("2 saisies sélectionnées")).toBeVisible();
    await page.getByRole("button", { name: "Rejeter la sélection" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByText("Rejeter 2 saisies ?")).toBeVisible();
    await shotRef(page, "05-5", "dialogue-rejet");
    await dialog.getByRole("button", { name: "Garder en attente" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText("2 saisies sélectionnées")).toBeVisible();
    expect(await statusOf("lot-a")).toBe("SUBMITTED");
    expect(await statusOf("lot-b")).toBe("SUBMITTED");

    // Échec partiel : la ligne en échec reste cochée, l'autre sort de la file.
    await page.route(new RegExp(`/api/time-entries/${ids["lot-b"]}/approve$`), (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "panne simulée" }) }),
    );
    await page.getByRole("button", { name: "Approuver la sélection" }).click();
    await toastText(page, /Impossible de traiter 1 saisie\. Réessayez\./);
    await expect(approvalRow(page, "lot-a")).toHaveCount(0, { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(approvalRow(page, "lot-b").getByRole("checkbox")).toBeChecked();
    await expect(page.getByText("1 saisie sélectionnée")).toBeVisible();
    await shotRef(page, "05-5", "echec-partiel");
    await page.unroute(new RegExp(`/api/time-entries/${ids["lot-b"]}/approve$`));
    // Le toast d'échec recouvre la barre de lot (coin bas droit) : clic dispatché sur le bouton.
    await page.getByRole("button", { name: "Approuver la sélection" }).dispatchEvent("click");
    await expect(approvalRow(page, "lot-b")).toHaveCount(0, { timeout: SLOW_UI_TIMEOUT_MS });
    expect(await statusOf("lot-a")).toBe("APPROVED");
    expect(await statusOf("lot-b")).toBe("APPROVED");

    // Rejet par lot confirmé, puis sélection globale jusqu'à l'état vide.
    const member = await timeApi("member");
    for (const [name, day] of [["rejet-lot-1", days[0]], ["rejet-lot-2", days[1]]] as const) {
      ids[name] = await createEntry(member, { projectId: project.id, date: day, minutes: HALF_HOUR, description: note(name) });
      await submitEntry(member, ids[name]);
    }
    await member.dispose();
    await page.reload();
    await approvalRow(page, "rejet-lot-1").getByRole("checkbox").check();
    await approvalRow(page, "rejet-lot-2").getByRole("checkbox").check();
    await page.getByRole("button", { name: "Rejeter la sélection" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Rejeter la sélection" }).click();
    await toastText(page, /2 saisies rejetées\./);
    expect(await statusOf("rejet-lot-1")).toBe("REJECTED");
    const selectAll = page.getByLabel("Tout sélectionner");
    if ((await selectAll.count()) > 0) {
      await selectAll.check();
      await page.getByRole("button", { name: "Approuver la sélection" }).click();
    }
    await expect(page.getByText("Rien à approuver")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await shotRef(page, "05-5", "rien-a-approuver");

    // Une saisie rejetée modifiée par son auteur repasse en brouillon (contrôle UI-SPEC 10).
    const author = await timeApi("member");
    const patched = await author.patch(`/api/time-entries/${ids.rejeter}`, { data: { durationMinutes: 100 } });
    expect(patched.ok()).toBe(true);
    await author.dispose();
    expect(await statusOf("rejeter")).toBe("DRAFT");
  });

  test("05-5 : owner consultant un membre : bandeau « Lecture seule. », aucun bouton d'écriture", async ({ page }) => {
    await openWeek(page, monday);
    await page.getByRole("combobox", { name: "Membre" }).click();
    await page.getByRole("option", { name: "uat-member", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`member=${seed().users.member.userId}`));
    await expect(page.getByText("Vous consultez le temps de uat-member. Lecture seule.")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("rowheader", { name: new RegExp(escapeRegex(project.title)) })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("textbox", { name: /: durée$/ })).toHaveCount(0);
    for (const name of ["Ajouter une ligne", "Soumettre la semaine"]) {
      await expect(page.getByRole("button", { name })).toHaveCount(0);
    }
    await shotRef(page, "05-5", "membre-consulte-grille");
    await page.getByRole("tab", { name: "Liste" }).click();
    await expect(page.getByRole("row").filter({ hasText: project.title }).first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    for (const name of ["Modifier la saisie", "Supprimer la saisie", "Soumettre la saisie"]) {
      await expect(page.getByRole("button", { name })).toHaveCount(0);
    }
    await shotRef(page, "05-5", "membre-consulte-liste");
  });

  test("05-5 : member sans onglet ni sélecteur, refusé côté serveur (T-01-63)", async ({ browser }) => {
    const context = await browser.newContext({ storageState: storageStatePath("member") });
    const page = await context.newPage();
    await openWeek(page, monday, "approvals");
    await expect(page.getByRole("tab", { name: "À approuver" })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Grille" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("combobox", { name: "Membre" })).toHaveCount(0);
    await expect(page.getByText("Rien à approuver")).toHaveCount(0);
    await shotRef(page, "05-5", "member-sans-onglet");
    await context.close();

    const member = await timeApi("member");
    const target = await createEntry(member, { projectId: project.id, date: days[4], minutes: HALF_HOUR, description: note("refus") });
    await submitEntry(member, target);
    for (const response of [
      await member.get("/api/time-entries/approvals"),
      await member.get("/api/time-entries/members"),
      await member.get(`/api/time-entries?userId=${seed().users.owner.userId}&from=${monday}&to=${addDays(monday, 6)}`),
      await member.patch(`/api/time-entries/${target}/approve`),
      await member.patch(`/api/time-entries/${target}/reject`),
    ]) {
      expect(response.status()).toBe(FORBIDDEN);
    }
    await member.dispose();
  });

  test("05-5 : viewer sans aucune écriture (UI et serveur)", async ({ browser }) => {
    const context = await browser.newContext({ storageState: storageStatePath("viewer") });
    const page = await context.newPage();
    await openWeek(page, "2026-02-02");
    await expect(page.getByText("Aucune saisie cette semaine")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("form", { name: "Démarrer un chrono" })).toHaveCount(0);
    for (const name of ["Ajouter une ligne", "Soumettre la semaine", "Mettre en pause", "Arrêter le chrono"]) {
      await expect(page.getByRole("button", { name })).toHaveCount(0);
    }
    await expect(page.getByRole("tab", { name: "À approuver" })).toHaveCount(0);
    await shotRef(page, "05-5", "viewer");
    await context.close();

    const viewer = await timeApi("viewer");
    const attempts = [
      await viewer.post("/api/time-entries", { data: { projectId: project.id, date: days[0], durationMinutes: HALF_HOUR, billable: true } }),
      await viewer.post("/api/timer/start", { data: { projectId: project.id } }),
      await viewer.patch(`/api/time-entries/${ids["lot-a"]}/approve`),
      await viewer.patch(`/api/time-entries/${ids["lot-a"]}/reject`),
      await viewer.get("/api/time-entries/approvals"),
    ];
    for (const response of attempts) expect(response.status()).toBe(FORBIDDEN);
    await viewer.dispose();
  });
});
