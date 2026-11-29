import { expect, test, type Page } from "@playwright/test";
import {
  apiAs,
  createClientOrg,
  createDraft,
  getSettings,
  patchSettings,
  restoreSettings,
  uniqueTitle,
  type OrgSettings,
} from "../fixtures/composition-data";
import { storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";

// UAT v1.2 07 #6 (taux de TVA par défaut, owner / member), 06 #2 (identité légale vendeur et acheteur, checklist qui
// débloque l'émission) et 01 #1 (SIREN / SIRET depuis le CRM), étendus à la réforme (phase 02 v1.3) : SIRET vendeur,
// SIREN hérité à 9 chiffres, option débits, entité publique et surcharge de routage du client, champs légaux
// réservés à l'owner. Les réglages de l'org du seed sont restaurés après chaque scénario qui les modifie : les specs
// suivantes retrouvent l'état du seed.

const SLOW_UI_TIMEOUT_MS = 15_000;
const VALID_SIREN = "552100554";
const VALID_SIRET = "55210055400005";
const LUHN_INVALID = "123456789";
const SELLER_LUHN_INVALID = "55210055400006";
const LEGACY_SIREN = "552100554";
const ROUTING_OVERRIDE = "552100554_SERVICE";
const HTTP_FORBIDDEN = 403;
const HTTP_BAD_REQUEST = 400;
const SELLER_SIRET_ERROR = "Saisissez un SIRET valide de 14 chiffres.";
const OWNER_ONLY_HELP = "Modifiable par le propriétaire de l'organisation.";
const CLIENT_CHECK_ERROR = "Numéro invalide : le numéro de contrôle est incorrect.";
const CLIENT_LENGTH_ERROR = "Saisissez 9 chiffres (SIREN) ou 14 chiffres (SIRET).";
// Texte de la checklist groupée depuis 07-16 (08f2734).
const CHECKLIST_COMPLETE = "Informations complètes. La facture peut être émise.";

async function toastText(page: Page, pattern: RegExp): Promise<string> {
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: pattern }).first();
  await expect(toast).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  return (await toast.textContent()) ?? "";
}

async function selectRate(page: Page, rate: RegExp): Promise<void> {
  await page.locator("#vat-default-rate").click();
  await page.getByRole("option", { name: rate }).click();
}

test.describe.configure({ mode: "serial" });

test.describe("07 #6 : taux de TVA par défaut", () => {
  let before: OrgSettings;

  test.beforeAll(async () => {
    const owner = await apiAs("owner");
    before = await getSettings(owner);
    await patchSettings(owner, { vatRegime: "NORMAL", defaultVatRate: 0.2 });
    await owner.dispose();
  });

  test.afterAll(async () => {
    const owner = await apiAs("owner");
    await restoreSettings(owner, before);
    await owner.dispose();
  });

  test.describe("owner", () => {
    test.use({ storageState: storageStatePath("owner") });

    test("07-6 : valeur initiale 20 %, enregistrement, persistance, erreur inline", async ({ page }) => {
      await page.goto("/settings/vat");
      await expect(page.getByRole("heading", { name: "TVA & Localisation" })).toBeVisible();
      const rate = page.locator("#vat-default-rate");
      await expect(rate).toHaveText(/^20\s%$/, { timeout: SLOW_UI_TIMEOUT_MS });
      await shotRef(page, "07-6", "owner-taux-initial");

      await selectRate(page, /^10\s%$/);
      await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await toastText(page, /Paramètres enregistrés\./);
      await shotRef(page, "07-6", "owner-enregistre");

      await page.reload();
      await expect(page.locator("#vat-default-rate")).toHaveText(/^10\s%$/, { timeout: SLOW_UI_TIMEOUT_MS });

      // Erreur inline : le serveur (autorité) refuse le taux ; l'UI n'affiche pas de toast générique.
      await page.route("**/api/orgs/me/settings", async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        return route.fulfill({
          status: HTTP_BAD_REQUEST,
          contentType: "application/json",
          body: JSON.stringify({ message: ["defaultVatRate must not be greater than 1"] }),
        });
      });
      await selectRate(page, /^5,5\s%$/);
      await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await expect(page.locator("#vat-default-rate-error")).toHaveText("Taux de TVA invalide.");
      await shotRef(page, "07-6", "owner-erreur-inline");
    });
  });

  test.describe("member", () => {
    test.use({ storageState: storageStatePath("member") });

    test("07-6 : le member ne peut pas modifier le taux (refus serveur, valeur inchangée)", async ({ page }) => {
      const owner = await apiAs("owner");
      await patchSettings(owner, { defaultVatRate: 0.2 });
      await page.goto("/settings/vat");
      await expect(page.locator("#vat-default-rate")).toHaveText(/^20\s%$/, { timeout: SLOW_UI_TIMEOUT_MS });
      await selectRate(page, /^10\s%$/);
      await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await toastText(page, /Impossible d'enregistrer\. Vérifiez les champs et réessayez\./);
      await shotRef(page, "07-6", "member-refuse");
      expect((await getSettings(owner)).defaultVatRate).toBe("0.2000");

      // T-01-60 : le refus vient bien du serveur, pour member comme pour viewer.
      for (const role of ["member", "viewer"] as const) {
        const api = await apiAs(role);
        const res = await api.patch("/api/orgs/me/settings", { data: { defaultVatRate: 0.1 } });
        expect(res.status(), `PATCH réglages par ${role}`).toBe(HTTP_FORBIDDEN);
        await api.dispose();
      }
      expect((await getSettings(owner)).defaultVatRate).toBe("0.2000");
      await owner.dispose();
    });
  });
});

test.describe("06 #2 : identité légale", () => {
  let before: OrgSettings;

  test.beforeAll(async () => {
    const owner = await apiAs("owner");
    before = await getSettings(owner);
    await owner.dispose();
  });

  test.afterAll(async () => {
    const owner = await apiAs("owner");
    await restoreSettings(owner, before);
    await owner.dispose();
  });

  test.describe("owner", () => {
    test.use({ storageState: storageStatePath("owner") });

    test("06-2 : vendeur, SIREN invalide refusé, la checklist du brouillon se complète et l'émission se débloque", async ({
      page,
    }) => {
      const owner = await apiAs("owner");
      await patchSettings(owner, { legalStreet: "", legalPostalCode: "", legalCity: "" });
      const draft = await createDraft(owner, {
        freeLines: [{ description: "Prestation identité légale", quantity: "1", unitPrice: "100", vatRate: 0.2 }],
      });

      await page.goto(`/invoices/${draft.id}`);
      await expect(page.getByRole("button", { name: "Émettre la facture" })).toBeDisabled({ timeout: SLOW_UI_TIMEOUT_MS });
      const checklist = page.getByRole("region", { name: "Avant d'émettre" });
      // Libellé pluralisé par i18next depuis 06-24 (« 3 informations à compléter »), plus « information(s) ».
      await expect(checklist.getByText(/\d+ informations? à compléter/)).toBeAttached();
      await shotRef(page, "06-2", "checklist-vendeur-incomplete");

      const sellerLinks = checklist.getByRole("link", { name: "Compléter dans Identité légale" });
      await expect(sellerLinks).toHaveCount(3);
      await sellerLinks.first().click();
      await expect(page).toHaveURL(/\/settings\/legal$/);
      await expect(page.getByRole("heading", { name: "Identité légale" })).toBeVisible();

      // SIRET invalide refusé (14 chiffres + contrôle Luhn), aucune sauvegarde.
      await page.locator("#legal-siret").fill(SELLER_LUHN_INVALID);
      await page.locator("#legal-siret").blur();
      await expect(page.locator("#legal-siret-error")).toHaveText(SELLER_SIRET_ERROR);
      await page.locator("#legal-siret").fill("12345");
      await page.locator("#legal-siret").blur();
      await expect(page.locator("#legal-siret-error")).toHaveText(SELLER_SIRET_ERROR);
      await shotRef(page, "06-2", "siret-invalide");

      // SIRET valide : le SIREN (BT-30) en est déduit et affiché.
      await page.locator("#legal-siret").fill(VALID_SIRET);
      await expect(page.getByText(`SIREN déduit : ${VALID_SIREN}`)).toBeVisible();
      await page.locator("#legal-street").fill("12 rue de la Paix");
      await page.locator("#legal-postal-code").fill("75002");
      await page.locator("#legal-city").fill("Paris");
      await page.getByRole("button", { name: "Enregistrer l'identité légale" }).click();
      await toastText(page, /Identité légale enregistrée\./);
      await shotRef(page, "06-2", "identite-enregistree");

      await page.goBack();
      await expect(page.getByText(CHECKLIST_COMPLETE)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      await expect(page.getByRole("button", { name: "Émettre la facture" })).toBeEnabled();
      await shotRef(page, "06-2", "checklist-vendeur-complete");
      await owner.dispose();
    });

    test("06-2 : acheteur, dialogue « Modifier l'organisation » depuis la checklist, l'émission se débloque", async ({
      page,
    }) => {
      const owner = await apiAs("owner");
      const client = await createClientOrg(owner, uniqueTitle("Client sans identité"));
      const draft = await createDraft(owner, {
        clientOrgId: client.id,
        freeLines: [{ description: "Prestation client incomplet", quantity: "1", unitPrice: "100", vatRate: 0.2 }],
      });

      await page.goto(`/invoices/${draft.id}`);
      await expect(page.getByRole("button", { name: "Émettre la facture" })).toBeDisabled({ timeout: SLOW_UI_TIMEOUT_MS });
      await shotRef(page, "06-2", "checklist-acheteur-incomplete");
      await page.getByRole("button", { name: "Modifier le client" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Modifier l'organisation" });

      // Mode strict : champs requis à l'émission bloquants, SIREN invalide refusé.
      await dialog.getByRole("button", { name: "Enregistrer l'organisation" }).click();
      await expect(dialog.locator("#client-org-siren-error")).toBeVisible();
      await dialog.getByLabel("SIREN / SIRET").fill(LUHN_INVALID);
      await dialog.getByRole("button", { name: "Enregistrer l'organisation" }).click();
      await expect(dialog.locator("#client-org-siren-error")).toHaveText(CLIENT_CHECK_ERROR);
      await shotRef(page, "06-2", "dialogue-siren-invalide");

      await dialog.getByLabel("SIREN / SIRET").fill(VALID_SIREN);
      await dialog.getByLabel("Rue").fill("3 place Bellecour");
      await dialog.getByLabel("Code postal").fill("69002");
      await dialog.getByLabel("Ville").fill("Lyon");
      await dialog.getByRole("button", { name: "Enregistrer l'organisation" }).click();
      await toastText(page, /Organisation mise à jour\./);
      await expect(page.getByText(CHECKLIST_COMPLETE)).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      await expect(page.getByRole("button", { name: "Émettre la facture" })).toBeEnabled();
      await shotRef(page, "06-2", "checklist-acheteur-complete");
      await owner.dispose();
    });
  });

  test.describe("member", () => {
    test.use({ storageState: storageStatePath("member") });

    test("06-2 : le member voit la carte « Accès réservé » et aucun formulaire", async ({ page }) => {
      await page.goto("/settings/legal");
      await expect(page.getByRole("heading", { name: "Accès réservé" })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      await expect(page.getByText("Cette page est réservée au propriétaire de l'organisation.")).toBeVisible();
      await expect(page.locator("#legal-siret")).toHaveCount(0);
      await shotRef(page, "06-2", "member-acces-reserve");
    });
  });
});

test.describe("02 : réglages de la réforme (SIRET hérité, option débits)", () => {
  test.use({ storageState: storageStatePath("owner") });
  let before: OrgSettings;

  test.beforeEach(async () => {
    const owner = await apiAs("owner");
    before = await getSettings(owner);
    await owner.dispose();
  });

  test.afterEach(async () => {
    const owner = await apiAs("owner");
    await restoreSettings(owner, before);
    await owner.dispose();
  });

  test("02 : SIREN hérité à 9 chiffres, champ pré-rempli et avertissement à compléter", async ({ page }) => {
    // Le DTO refuse d'écrire 9 chiffres : la valeur v1.2 est simulée sur la réponse réelle de la lecture.
    await page.route("**/api/orgs/me/settings", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const body = (await response.json()) as Record<string, unknown>;
      return route.fulfill({ response, json: { ...body, siret: LEGACY_SIREN } });
    });
    await page.goto("/settings/legal");
    await expect(page.locator("#legal-siret")).toHaveValue(LEGACY_SIREN, { timeout: SLOW_UI_TIMEOUT_MS });
    const warning = page.getByRole("status").filter({ hasText: "Votre SIREN est enregistré sur 9 chiffres" });
    await expect(warning).toBeVisible();
    await shotRef(page, "02", "siren-herite-avertissement");
  });

  test("02 : option débits désactivée en franchise, active en régime normal, persistée", async ({ page }) => {
    const owner = await apiAs("owner");
    await patchSettings(owner, { vatRegime: "FRANCHISE" });
    await page.goto("/settings/legal");
    const debits = page.locator("#legal-vat-on-debits");
    await expect(debits).toBeDisabled({ timeout: SLOW_UI_TIMEOUT_MS });
    await expect(page.getByText("Indisponible en franchise en base de TVA.")).toBeVisible();
    await shotRef(page, "02", "debits-franchise");

    await patchSettings(owner, { vatRegime: "NORMAL" });
    await page.reload();
    await expect(debits).toBeEnabled({ timeout: SLOW_UI_TIMEOUT_MS });
    await debits.click();
    await page.getByRole("button", { name: "Enregistrer l'identité légale" }).click();
    await toastText(page, /Identité légale enregistrée\./);
    await shotRef(page, "02", "debits-actives");
    expect((await getSettings(owner)).vatOnDebits).toBe(true);
    await owner.dispose();
  });
});

test.describe("01 #1 : SIREN / SIRET depuis le CRM", () => {
  test.use({ storageState: storageStatePath("owner") });

  test("01-1 : saisie dans le dialogue client, Luhn invalide rejeté, valeur persistée après rechargement", async ({ page }) => {
    const owner = await apiAs("owner");
    const client = await createClientOrg(owner, uniqueTitle("Client SIREN CRM"));
    await page.goto(`/organisations/${client.id}`);
    await expect(page.getByRole("heading", { name: client.name })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await shotRef(page, "01-1", "fiche-sans-siren");

    await page.getByRole("button", { name: "Modifier l'organisation" }).click();
    const dialog = page.getByRole("dialog", { name: "Modifier l'organisation" });
    const siren = dialog.getByLabel("SIREN / SIRET");

    // Longueur incorrecte puis Luhn invalide : message inline, aucune sauvegarde.
    await siren.fill("12345");
    await dialog.getByRole("button", { name: "Enregistrer l'organisation" }).click();
    await expect(dialog.locator("#client-org-siren-error")).toHaveText(CLIENT_LENGTH_ERROR);
    await siren.fill(LUHN_INVALID);
    await dialog.getByRole("button", { name: "Enregistrer l'organisation" }).click();
    await expect(dialog.locator("#client-org-siren-error")).toHaveText(CLIENT_CHECK_ERROR);
    await shotRef(page, "01-1", "luhn-invalide");
    expect((await (await owner.get(`/api/client-orgs/${client.id}`)).json()).siren).toBeNull();

    // SIRET valide (14 chiffres) : enregistré, réaffiché, persistant après rechargement.
    await siren.fill(VALID_SIRET);
    await dialog.getByRole("button", { name: "Enregistrer l'organisation" }).click();
    await toastText(page, /Organisation mise à jour\./);
    const shown = page.locator("dt", { hasText: "SIREN / SIRET" }).locator("xpath=following-sibling::dd");
    await expect(shown).toHaveText(VALID_SIRET);
    await shotRef(page, "01-1", "siret-enregistre");
    await page.reload();
    await expect(shown).toHaveText(VALID_SIRET, { timeout: SLOW_UI_TIMEOUT_MS });

    // SIREN (9 chiffres) valide accepté lui aussi.
    await page.getByRole("button", { name: "Modifier l'organisation" }).click();
    await dialog.getByLabel("SIREN / SIRET").fill(VALID_SIREN);
    await dialog.getByRole("button", { name: "Enregistrer l'organisation" }).click();
    await toastText(page, /Organisation mise à jour\./);
    await expect(shown).toHaveText(VALID_SIREN);
    await shotRef(page, "01-1", "siren-persiste");
    await owner.dispose();
  });
});

test.describe("02 : champs légaux du client (entité publique, routage)", () => {
  test.describe("owner", () => {
    test.use({ storageState: storageStatePath("owner") });

    test("02-2 : entité publique et surcharge persistées, badge sur la fiche, masquées hors France", async ({ page }) => {
      const owner = await apiAs("owner");
      const client = await createClientOrg(owner, uniqueTitle("Client public"));
      await owner.patch(`/api/client-orgs/${client.id}`, { data: { siren: VALID_SIRET } });
      await page.goto(`/organisations/${client.id}`);
      await expect(page.getByRole("heading", { name: client.name })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });

      await page.getByRole("button", { name: "Modifier l'organisation" }).click();
      const dialog = page.getByRole("dialog", { name: "Modifier l'organisation" });
      await dialog.getByRole("checkbox", { name: "Entité publique" }).check();
      await dialog.getByLabel("Adresse de facturation électronique (facultatif)").fill(ROUTING_OVERRIDE);
      await shotRef(page, "02-2", "entite-publique-surcharge");
      await dialog.getByRole("button", { name: "Enregistrer l'organisation" }).click();
      await toastText(page, /Organisation mise à jour\./);
      await expect(page.getByText("Entité publique", { exact: true })).toBeVisible();

      await page.reload();
      await expect(page.getByText("Entité publique", { exact: true })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      await page.getByRole("button", { name: "Modifier l'organisation" }).click();
      await expect(dialog.getByRole("checkbox", { name: "Entité publique" })).toBeChecked();
      await expect(dialog.getByLabel("Adresse de facturation électronique (facultatif)")).toHaveValue(ROUTING_OVERRIDE);

      // Hors France : ni la case ni la surcharge, les deux valeurs sont neutralisées à l'enregistrement.
      await dialog.locator("#client-org-country").click();
      await page.getByRole("option", { name: /^BE/ }).click();
      await expect(dialog.getByRole("checkbox", { name: "Entité publique" })).toHaveCount(0);
      await expect(dialog.getByLabel("Adresse de facturation électronique (facultatif)")).toHaveCount(0);
      await shotRef(page, "02-2", "client-etranger");
      await dialog.getByRole("button", { name: "Enregistrer l'organisation" }).click();
      await toastText(page, /Organisation mise à jour\./);
      const saved = (await (await owner.get(`/api/client-orgs/${client.id}`)).json()) as {
        isPublicEntity: boolean;
        routingAddress: string | null;
        country: string;
      };
      expect(saved).toMatchObject({ country: "BE", isPublicEntity: false, routingAddress: null });
      await owner.dispose();
    });
  });

  test.describe("member", () => {
    test.use({ storageState: storageStatePath("member") });

    test("02-3 : le member voit les champs légaux désactivés, modifie la ville, le SIREN reste inchangé", async ({ page }) => {
      const owner = await apiAs("owner");
      const client = await createClientOrg(owner, uniqueTitle("Client member"));
      await owner.patch(`/api/client-orgs/${client.id}`, { data: { siren: VALID_SIREN } });
      await page.goto(`/organisations/${client.id}`);
      await expect(page.getByRole("heading", { name: client.name })).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });

      await page.getByRole("button", { name: "Modifier l'organisation" }).click();
      const dialog = page.getByRole("dialog", { name: "Modifier l'organisation" });
      await expect(dialog.getByLabel("SIREN / SIRET")).toBeDisabled();
      await expect(dialog.getByRole("checkbox", { name: "Entité publique" })).toBeDisabled();
      await expect(dialog.getByLabel("Adresse de facturation électronique (facultatif)")).toBeDisabled();
      // Quatre champs réservés à l'owner depuis le fix 02 WR-04 : SIREN/SIRET, entité publique, adresse électronique et pays.
      await expect(dialog.getByRole("combobox", { name: "Pays" })).toBeDisabled();
      await expect(dialog.getByText(OWNER_ONLY_HELP)).toHaveCount(4);
      await shotRef(page, "02-3", "member-champs-legaux-desactives");

      await dialog.getByLabel("Ville").fill("Lille");
      await dialog.getByRole("button", { name: "Enregistrer l'organisation" }).click();
      await toastText(page, /Organisation mise à jour\./);

      const saved = (await (await owner.get(`/api/client-orgs/${client.id}`)).json()) as { city: string; siren: string };
      expect(saved.city).toBe("Lille");
      expect(saved.siren).toBe(VALID_SIREN);
      await owner.dispose();
    });
  });
});
