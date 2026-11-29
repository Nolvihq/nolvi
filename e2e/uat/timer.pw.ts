import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";
import { apiAs, createProject, uniqueTitle, type ProjectRef } from "../fixtures/composition-data";
import { seed, storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";
import {
  createProposalDraft,
  currentTimer,
  listEntries,
  startTimerApi,
  stopTimerIfAny,
} from "../fixtures/time-data";

// UAT v1.2 05 #2 (timer de bout en bout) et partie « widget / carte de démarrage » des 12 contrôles de 05 #1.
// Le rendu visuel reste un contrôle humain (plan 01-20) : ici les libellés, états et attributs aria sont des assertions DOM.

const SLOW_UI_TIMEOUT_MS = 15_000;
const WEB_ORIGIN = "http://localhost:5173";
const TICK_WAIT_MS = 2_200;
const PAUSE_WAIT_MS = 3_000;
const MS_PER_SECOND = 1_000;
const CLOCK_PATTERN = /^\d+:\d{2}:\d{2}$/;
const TODAY_PARIS = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" });
const parisToday = (): string => TODAY_PARIS.format(new Date());

function widgetClock(page: Page) {
  return page.getByRole("timer");
}

function clockSeconds(text: string): number {
  const [h, m, s] = text.split(":").map(Number);
  return h * 3600 + m * 60 + s;
}

async function chooseProject(page: Page, title: string): Promise<void> {
  await page.getByRole("combobox", { name: "Projet" }).click();
  // L'org du seed accumule des projets au fil des specs : la liste Radix déborde du viewport et le clic de Playwright
  // ne la fait pas défiler. Le focus fait défiler l'option dans la liste, Entrée la choisit.
  await page.getByRole("option", { name: title, exact: true }).focus();
  await page.keyboard.press("Enter");
}

async function toastText(page: Page, pattern: RegExp) {
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: pattern }).first();
  await expect(toast).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  return toast;
}

async function dedicatedOwnerSession() {
  const data = seed();
  const api = await request.newContext({ baseURL: WEB_ORIGIN, extraHTTPHeaders: { origin: WEB_ORIGIN } });
  try {
    const signIn = await api.post("/api/auth/sign-in/email", {
      data: { email: data.users.owner.email, password: data.users.owner.password },
    });
    expect(signIn.ok()).toBe(true);
    const active = await api.post("/api/auth/organization/set-active", { data: { organizationId: data.orgId } });
    expect(active.ok()).toBe(true);
    return await api.storageState();
  } finally {
    await api.dispose();
  }
}

test.describe.configure({ mode: "serial" });

test.describe("05 : timer et widget", () => {
  test.use({ storageState: storageStatePath("owner") });

  let owner: APIRequestContext;
  let projectA: ProjectRef;
  let projectB: ProjectRef;

  test.beforeAll(async () => {
    owner = await apiAs("owner");
    await stopTimerIfAny(owner);
    projectA = await createProject(owner, { title: uniqueTitle("Chrono A"), budgetUnitPrice: 100 });
    projectB = await createProject(owner, { title: uniqueTitle("Chrono B"), budgetUnitPrice: 100 });
  });

  test.afterEach(async () => {
    await stopTimerIfAny(owner);
  });

  test.afterAll(async () => {
    await owner.dispose();
  });

  test("05-1 : widget du header et carte « Démarrer un chrono » (contrôles UI-SPEC 1, 2, 11)", async ({ page }) => {
    const proposalId = await createProposalDraft(owner, uniqueTitle("Prop éditeur"));

    // Contrôle 1 : le widget est visible sur toutes les pages, y compris l'éditeur de proposition (shell large).
    for (const path of ["/time", "/projects", "/invoices", `/proposals/${proposalId}`]) {
      await page.goto(path);
      await expect(page.getByRole("button", { name: "Démarrer un chrono" }).first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    }
    await shotRef(page, "05-1", "widget-editeur-propositions");

    // Carte de démarrage : libellés, facturable coché par défaut, projet obligatoire, onglets Grille / Liste / À approuver.
    await page.goto("/time");
    const form = page.getByRole("form", { name: "Démarrer un chrono" });
    await expect(form.getByRole("heading", { name: "Démarrer un chrono" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(form.getByLabel("Description (facultatif)")).toHaveAttribute("placeholder", "Sur quoi travaillez-vous ?");
    await expect(form.getByRole("checkbox", { name: "Facturable" })).toBeChecked();
    await expect(form.getByRole("button", { name: "Démarrer le chrono" })).toBeEnabled();
    await form.getByRole("button", { name: "Démarrer le chrono" }).click();
    await expect(form.getByText("Choisissez un projet.")).toBeVisible();
    await expect(form.getByRole("combobox", { name: "Projet" })).toHaveAttribute("aria-invalid", "true");
    for (const tab of ["Grille", "Liste", "À approuver"]) {
      await expect(page.getByRole("tab", { name: tab })).toBeVisible();
    }
    await shotRef(page, "05-1", "carte-demarrer-erreur-projet");

    // Contrôle 11 : chrono actif = role="timer" sans région live, boutons nommés, clavier opérant.
    await startTimerApi(owner, projectA.id);
    await page.reload();
    const clock = widgetClock(page);
    await expect(clock).toHaveText(CLOCK_PATTERN, { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(clock).not.toHaveAttribute("aria-live", /.+/);
    expect(await clock.evaluate((node) => node.closest("[aria-live]") === null)).toBe(true);
    const pause = page.getByRole("button", { name: "Mettre en pause" });
    await expect(page.getByRole("button", { name: "Arrêter le chrono" })).toBeVisible();
    await pause.focus();
    await expect(pause).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("En pause", { exact: true })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByRole("button", { name: "Reprendre" })).toBeVisible();
    // Carte : le bouton annonce le remplacement, la note nomme le chrono en cours.
    await expect(form.getByRole("button", { name: "Arrêter et démarrer ce chrono" })).toBeVisible();
    await expect(form.getByText(`Un chrono tourne déjà sur « ${projectA.title} ».`)).toBeVisible();
    await shotRef(page, "05-1", "widget-en-pause");
  });

  test("05-2 : démarrer, pause, reprise, rechargement, stop et toast « Voir la saisie »", async ({ page }) => {
    await page.goto("/time");
    const form = page.getByRole("form", { name: "Démarrer un chrono" });
    await expect(form).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await chooseProject(page, projectA.title);
    await form.getByLabel("Description (facultatif)").fill("Chrono UAT 05-2");
    const startedAt = Date.now();
    await form.getByRole("button", { name: "Démarrer le chrono" }).click();

    const clock = widgetClock(page);
    await expect(clock).toHaveText(CLOCK_PATTERN, { timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByTitle(projectA.title)).toBeVisible();
    await shotRef(page, "05-2", "chrono-demarre");

    // Le compteur avance seul.
    const first = clockSeconds((await clock.textContent()) ?? "");
    await page.waitForTimeout(TICK_WAIT_MS);
    expect(clockSeconds((await clock.textContent()) ?? "")).toBeGreaterThan(first);

    // Pause : le compteur se fige et l'indicateur passe en « En pause ».
    await page.getByRole("button", { name: "Mettre en pause" }).click();
    await expect(page.getByText("En pause", { exact: true })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const pausedAt = Date.now();
    const frozen = (await clock.textContent()) ?? "";
    await page.waitForTimeout(PAUSE_WAIT_MS);
    expect(await clock.textContent()).toBe(frozen);
    await shotRef(page, "05-2", "chrono-en-pause");

    // Reprise puis rechargement : le chrono réapparaît avec l'écoulé serveur, pause exclue.
    const resumeStart = Date.now();
    await page.getByRole("button", { name: "Reprendre" }).click();
    await expect(page.getByRole("button", { name: "Mettre en pause" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    const pauseMs = resumeStart - pausedAt;
    expect(pauseMs).toBeGreaterThanOrEqual(PAUSE_WAIT_MS);
    await page.reload();
    await expect(widgetClock(page)).toHaveText(CLOCK_PATTERN, { timeout: SLOW_UI_TIMEOUT_MS });
    const snapshot = await currentTimer(owner);
    expect(snapshot?.state).toBe("RUNNING");
    const wallSeconds = (Date.now() - startedAt) / MS_PER_SECOND;
    expect(snapshot?.elapsedSeconds ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(wallSeconds - pauseMs / MS_PER_SECOND + 1);
    expect(snapshot?.elapsedSeconds ?? 0).toBeGreaterThanOrEqual(1);
    await shotRef(page, "05-2", "chrono-apres-rechargement");

    // Stop : saisie DRAFT arrondie à la minute (minimum 0:01), toast avec lien vers la liste.
    await page.getByRole("button", { name: "Arrêter le chrono" }).click();
    const toast = await toastText(page, /Saisie enregistrée : 0:01 sur /);
    await expect(toast).toContainText(projectA.title);
    await shotRef(page, "05-2", "toast-saisie-enregistree");
    await toast.getByRole("button", { name: "Voir la saisie" }).click();
    await expect(page).toHaveURL(/\/time\?tab=list/);
    const row = page.getByRole("row").filter({ hasText: "Chrono UAT 05-2" }).or(page.getByRole("row").filter({ hasText: projectA.title }));
    await expect(row.first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(row.first()).toContainText("0:01");
    await expect(row.first()).toContainText("Brouillon");
    await shotRef(page, "05-2", "liste-saisie-brouillon");

    const today = parisToday();
    const created = (await listEntries(owner, today, today)).filter((entry) => entry.description === "Chrono UAT 05-2");
    expect(created).toHaveLength(1);
    expect(created[0].status).toBe("DRAFT");
    expect(created[0].durationMinutes).toBe(1);
    expect(created[0].description).toBe("Chrono UAT 05-2");
    expect(await currentTimer(owner)).toBeNull();
  });

  test("05-2 : fermeture de l'onglet puis déconnexion / reconnexion en cours de chrono", async ({ page, browser }) => {
    await startTimerApi(owner, projectA.id);
    await page.goto("/time");
    await expect(widgetClock(page)).toHaveText(CLOCK_PATTERN, { timeout: SLOW_UI_TIMEOUT_MS });
    await page.close();

    // Nouvel onglet sur une session dédiée : la déconnexion invalide la session côté serveur, celle du
    // storageState partagé par les autres specs ne doit pas être touchée.
    const context = await browser.newContext({ storageState: await dedicatedOwnerSession() });
    const reopened = await context.newPage();
    await reopened.goto("/time");
    await expect(widgetClock(reopened)).toHaveText(CLOCK_PATTERN, { timeout: SLOW_UI_TIMEOUT_MS });

    // Déconnexion via le bouton de la barre latérale, puis reconnexion par le formulaire.
    await reopened.getByRole("button", { name: "Déconnexion" }).click();
    await expect(reopened).toHaveURL(/\/login/, { timeout: SLOW_UI_TIMEOUT_MS });
    await shotRef(reopened, "05-2", "deconnecte");
    const user = seed().users.owner;
    await reopened.getByPlaceholder("vous@exemple.fr").fill(user.email);
    await reopened.getByPlaceholder("••••••••").fill(user.password);
    await reopened.getByRole("button", { name: "Se connecter" }).click();
    await expect(reopened).not.toHaveURL(/\/login/, { timeout: SLOW_UI_TIMEOUT_MS });
    // Une nouvelle session retombe sur l'organisation la plus ancienne de l'utilisateur (hook session.create.before) :
    // dans le seed, son organisation personnelle. Le sélecteur d'organisation n'existe pas encore (backlog 01-18),
    // on rétablit donc l'organisation de l'agence par l'API, comme le fait le global setup.
    const active = await reopened.request.post("/api/auth/organization/set-active", {
      data: { organizationId: seed().orgId },
      headers: { origin: WEB_ORIGIN },
    });
    expect(active.ok()).toBe(true);
    await reopened.goto("/time");
    await expect(widgetClock(reopened)).toHaveText(CLOCK_PATTERN, { timeout: SLOW_UI_TIMEOUT_MS });
    await shotRef(reopened, "05-2", "reconnecte-chrono-retrouve");
    await context.close();
  });

  test("05-2 : un second chrono arrête le premier avec toast, projet non actif refusé", async ({ page }) => {
    await startTimerApi(owner, projectA.id);
    await page.goto("/time");
    const form = page.getByRole("form", { name: "Démarrer un chrono" });
    await expect(widgetClock(page)).toHaveText(CLOCK_PATTERN, { timeout: SLOW_UI_TIMEOUT_MS });
    await chooseProject(page, projectB.title);
    await form.getByRole("button", { name: "Arrêter et démarrer ce chrono" }).click();
    const toast = await toastText(page, /Chrono précédent arrêté : 0:01 sur /);
    await expect(toast).toContainText(projectA.title);
    await expect(page.getByTitle(projectB.title)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await shotRef(page, "05-2", "second-chrono-toast");
    const today = parisToday();
    const stopped = (await listEntries(owner, today, today)).filter((entry) => entry.projectId === projectA.id);
    expect(stopped.length).toBeGreaterThanOrEqual(1);
    await stopTimerIfAny(owner);

    // Projet non actif : absent de la liste de la carte, refusé par le serveur (400 « projet non actif »).
    const closed = await createProject(owner, { title: uniqueTitle("Chrono clos"), budgetUnitPrice: 100 });
    const patch = await owner.patch(`/api/projects/${closed.id}`, { data: { status: "COMPLETED" } });
    expect(patch.ok()).toBe(true);
    await page.reload();
    await page.getByRole("combobox", { name: "Projet" }).click();
    await expect(page.getByRole("option", { name: projectB.title, exact: true })).toBeVisible();
    await expect(page.getByRole("option", { name: closed.title, exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    const refused = await owner.post("/api/timer/start", { data: { projectId: closed.id } });
    expect(refused.status()).toBe(400);
    expect(await refused.text()).toContain("Projet non actif : impossible de démarrer un chrono.");
    expect(await currentTimer(owner)).toBeNull();
    await shotRef(page, "05-2", "projet-non-actif");
  });
});
