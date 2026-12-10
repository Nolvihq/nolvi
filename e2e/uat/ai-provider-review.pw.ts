import { expect, test, type APIRequestContext } from "@playwright/test";
import { apiAs } from "../fixtures/composition-data";
import { storageStatePath } from "../fixtures/harness";
import { proposalWithOffGridLines, sendProposal, type OffGridProposal } from "../fixtures/mcp-data";
import { shotRef } from "../fixtures/shots";

// UAT phase 05 (AIP-01, AIP-02, AGR-01, AGR-02, D-07, D-14, D-15) : le statut du modèle de l'instance est factuel et
// sans marque dans l'interface (modèle factice du harnais, absent de la liste validée), et une proposition dont deux
// lignes sont hors de la grille tarifaire montre deux pastilles « À vérifier » et la notice ambre, qui passe au
// singulier quand l'utilisateur vérifie une ligne. Le lien public de la proposition ne montre jamais le marqueur.

const SLOW_UI_TIMEOUT_MS = 15_000;
const SCENARIO_TIMEOUT_MS = 90_000;
const TABLET_VIEWPORT = { width: 768, height: 1024 };
const MIN_DESCRIPTION_WIDTH_PX = 128;
const UNTESTED_BADGE = "Non testé";
const TESTED_BADGE = "Testé par le projet";
const UNTESTED_NOTICE =
  "Ce modèle ne figure pas dans la liste des modèles validés par le projet. Il peut fonctionner, mais la qualité des propositions n'est pas vérifiée : relisez-les avant envoi.";
const REVIEW_BADGE = "À vérifier";
const CHECK_LINE_LABEL = "Marquer la ligne comme vérifiée";
const PLURAL_NOTICE = "2 lignes à vérifier : prix proposés par un assistant, hors de votre grille tarifaire.";
const SINGULAR_NOTICE = "1 ligne à vérifier : prix proposé par un assistant, hors de votre grille tarifaire.";
const BRAND_NAMES = /anthropic|claude|openai|gpt|gemini|mistral|bedrock/i;
const LONG_DESCRIPTION_CHARS = 200;

test.describe.configure({ mode: "serial" });
test.use({ storageState: storageStatePath("owner") });

let owner: APIRequestContext;
let proposal: OffGridProposal;

test.describe("UAT statut du modèle et lignes à vérifier", () => {
  test.setTimeout(SCENARIO_TIMEOUT_MS);

  test.beforeAll(async () => {
    owner = await apiAs("owner");
    proposal = await proposalWithOffGridLines(owner, `Prop lignes hors grille ${Date.now()}`);
  });

  test.afterAll(async () => {
    await owner.dispose();
  });

  test("IA & quotas : pastille « Non testé » et notice exacte pour un modèle hors liste, sans nom de marque", async ({ page }) => {
    await page.goto("/settings/ai");
    await expect(page.getByRole("heading", { name: "IA & quotas" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });

    const badge = page.getByText(UNTESTED_BADGE, { exact: true });
    await expect(badge).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText(TESTED_BADGE, { exact: true })).toHaveCount(0);

    const notice = page.getByRole("status").filter({ hasText: UNTESTED_NOTICE });
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText(UNTESTED_NOTICE);

    // Neutralité : ni la pastille ni la notice ne nomment un fournisseur ou un modèle.
    expect(UNTESTED_BADGE).not.toMatch(BRAND_NAMES);
    expect((await notice.textContent()) ?? "").not.toMatch(BRAND_NAMES);
    await shotRef(page, "05-19", "ia-quotas-non-teste");
  });

  test("deux lignes hors grille : deux pastilles et notice au pluriel, Check sur une ligne passe au singulier", async ({ page }) => {
    await page.setViewportSize(TABLET_VIEWPORT);
    await page.goto(`/proposals/${proposal.id}`);

    await expect(page.getByText(PLURAL_NOTICE)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText(REVIEW_BADGE, { exact: true })).toHaveCount(2);
    await expect(page.getByRole("button", { name: CHECK_LINE_LABEL })).toHaveCount(2);
    // La description de 200 caractères est entière dans le champ et reste lisible (au moins 8rem, pastille et Check
    // passent dessous) ; la ligne et l'en-tête de l'éditeur restent dans la fenêtre de 768 px.
    const descriptionField = page.locator(`input[value^="Prestation hors grille"]`);
    await expect(descriptionField).toHaveValue(proposal.longDescription);
    const descriptionBox = await descriptionField.boundingBox();
    expect(descriptionBox?.width ?? 0, "description de ligne lisible").toBeGreaterThanOrEqual(MIN_DESCRIPTION_WIDTH_PX);
    const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(pageOverflow, "l'éditeur ne déborde pas à 768 px").toBeLessThanOrEqual(0);
    expect(proposal.longDescription).toHaveLength(LONG_DESCRIPTION_CHARS);
    for (const control of [
      page.getByRole("button", { name: "Supprimer la ligne" }).first(),
      page.getByRole("button", { name: CHECK_LINE_LABEL }).first(),
      page.getByRole("button", { name: "Exporter PDF" }),
    ]) {
      const box = await control.boundingBox();
      expect(box, "contrôle de ligne visible").not.toBeNull();
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(TABLET_VIEWPORT.width);
    }
    await shotRef(page, "05-19", "lignes-a-verifier-768");

    await page.getByRole("button", { name: CHECK_LINE_LABEL }).first().click();
    await expect(page.getByText(SINGULAR_NOTICE)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText(PLURAL_NOTICE)).toHaveCount(0);
    await expect(page.getByText(REVIEW_BADGE, { exact: true })).toHaveCount(1);
    await shotRef(page, "05-19", "lignes-a-verifier-singulier");

    // Le marqueur levé persiste après rechargement : l'API est l'autorité, pas l'état local.
    await page.reload();
    await expect(page.getByText(SINGULAR_NOTICE)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  });

  test("le lien public de la proposition ne montre aucune pastille ni notice de vérification", async ({ browser, page }) => {
    // L'envoi est refusé (409) tant qu'une ligne reste à vérifier : on confirme la dernière ligne avant d'envoyer.
    await page.goto(`/proposals/${proposal.id}`);
    await expect(page.getByText(SINGULAR_NOTICE)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await page.getByRole("button", { name: CHECK_LINE_LABEL }).click();
    await expect(page.getByText(REVIEW_BADGE, { exact: true })).toHaveCount(0);
    // Le rechargement prouve que la confirmation est enregistrée avant l'envoi.
    await page.reload();
    await expect(page.getByRole("button", { name: "Exporter PDF" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText(REVIEW_BADGE, { exact: true })).toHaveCount(0);
    const token = await sendProposal(owner, proposal.id);
    // Contexte vierge : le client qui ouvre le lien n'a pas de session Nolvi.
    const clientContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const clientPage = await clientContext.newPage();
    try {
      await clientPage.goto(`/p/${token}`);
      await expect(clientPage.getByText(proposal.title).first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      await expect(clientPage.getByText("Hébergement spécifique")).toBeVisible();
      await expect(clientPage.getByText(REVIEW_BADGE)).toHaveCount(0);
      await expect(clientPage.getByText(/ligne(s)? à vérifier/)).toHaveCount(0);
      await shotRef(clientPage, "05-19", "lien-public-sans-marqueur");
    } finally {
      await clientContext.close();
    }
  });
});
