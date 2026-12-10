import { expect, test, type APIRequestContext, type BrowserContext, type Locator, type Page } from "@playwright/test";
import {
  invoiceState,
  issueBankInvoice,
  statementCsv,
  type BankInvoice,
  type StatementRow,
} from "../fixtures/bank-data";
import { seed, setMailerConfigured, storageStatePath } from "../fixtures/harness";
import { shotRef } from "../fixtures/shots";

// UAT v1.4 phase 5 : page Banque (rapprochement bancaire). Parcours en série sur un état partagé : le premier test
// vérifie l'absence de relevé, les suivants importent, valident puis relancent. Une confirmation paie la facture par
// virement, sans retour possible : chaque validation passe par un dialogue qui nomme la facture et le montant.
// Les états sont relus à l'API, jamais déduits de l'écran seul.

const BASE_URL = "http://localhost:5173";
const MSG_NOT_CONFIRMABLE = "Ce crédit ne peut pas être confirmé dans son état actuel.";
const MSG_READ_FORBIDDEN = "Votre rôle ne permet pas de consulter le rapprochement bancaire.";

const PAYER = {
  safe: "Payeur Alpha",
  review: "Payeur Bravo",
  unmatched: "Payeur Charlie",
  debit: "Loyer Bureau",
  ignored: "Payeur Echo",
  pending: "Payeur Foxtrot",
  race: "Payeur Golf",
} as const;

const REVIEW_GAP_EUR = 0.16;
const UNMATCHED_EUR = 77.77;
const IGNORED_EUR = 55.55;
const DEBIT_EUR = -500;

interface Shared {
  a: BankInvoice;
  b: BankInvoice;
  c: BankInvoice;
  d: BankInvoice;
  race: BankInvoice;
  reminder: BankInvoice;
}

let ctx: Shared;
let ownerContext: BrowserContext;
let api: APIRequestContext;

test.describe.configure({ mode: "serial" });
test.use({ storageState: storageStatePath("owner") });

const eur = (value: number) => new RegExp(`${value.toFixed(2).replace(".", ",")}\\s*€`);
const row = (page: Page, payer: string): Locator => page.getByRole("row").filter({ hasText: payer });

async function openBank(page: Page): Promise<void> {
  await page.goto("/banking");
  await expect(page.getByRole("heading", { name: "Banque", level: 1 })).toBeVisible();
}

// Import par le champ fichier du dialogue ; renvoie le dialogue ouvert sur le résumé.
async function importCsv(page: Page, rows: readonly StatementRow[]): Promise<Locator> {
  await page.getByRole("button", { name: "Importer un relevé" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Importer un relevé" });
  await dialog.locator('input[type="file"]').setInputFiles({ name: "releve.csv", mimeType: "text/csv", buffer: statementCsv(rows) });
  await dialog.getByRole("button", { name: "Importer", exact: true }).click();
  await expect(dialog.getByText(/crédits? lus?/)).toBeVisible();
  return dialog;
}

test.beforeAll(async ({ browser }) => {
  ownerContext = await browser.newContext({ baseURL: BASE_URL, storageState: storageStatePath("owner") });
  api = ownerContext.request;
  await setMailerConfigured(true);
  ctx = {
    a: await issueBankInvoice(api, "Banque A (sûre)", 250),
    b: await issueBankInvoice(api, "Banque B (à vérifier)", 410),
    c: await issueBankInvoice(api, "Banque C (choisie à la main)", 330),
    d: await issueBankInvoice(api, "Banque D (témoin)", 170),
    race: await issueBankInvoice(api, "Banque G (concurrence)", 290),
    reminder: await issueBankInvoice(api, "Banque R (relance)", 370, true),
  };
});

test.afterAll(async () => {
  await ownerContext.close();
});

test("05 #1 : sans relevé, la page Banque explique le premier usage et propose l'import", async ({ page }) => {
  await openBank(page);
  await expect(page.getByText("Aucun relevé importé", { exact: true })).toBeVisible();
  await expect(page.getByText(/Importez un relevé bancaire \(CAMT\.053, OFX ou CSV\)/)).toBeVisible();
  // L'en-tête et l'état vide portent chacun le bouton d'import.
  await expect(page.getByRole("button", { name: "Importer un relevé" })).toHaveCount(2);
  await shotRef(page, "05-1", "premier-usage");
});

test("05 #2 : l'import d'un CSV classe une correspondance sûre, une à vérifier, une sans correspondance et ignore le débit", async ({ page }) => {
  await openBank(page);
  const dialog = await importCsv(page, [
    { payer: PAYER.safe, label: `Virement ${ctx.a.number}`, amount: ctx.a.ttc },
    { payer: PAYER.review, label: `Virement ${ctx.b.number}`, amount: ctx.b.ttc - REVIEW_GAP_EUR },
    { payer: PAYER.unmatched, label: "Virement divers sans numero", amount: UNMATCHED_EUR },
    { payer: PAYER.debit, label: "Loyer decembre", amount: DEBIT_EUR },
  ]);
  await expect(dialog.getByText("3 crédits lus")).toBeVisible();
  await expect(dialog.getByText("3 nouveaux")).toBeVisible();
  await expect(dialog.getByText("0 déjà importé")).toBeVisible();
  await expect(dialog.getByText("1 correspondance sûre")).toBeVisible();
  await expect(dialog.getByText("1 à vérifier")).toBeVisible();
  await expect(dialog.getByText("1 sans correspondance")).toBeVisible();
  await shotRef(page, "05-2", "resume-import");

  await dialog.getByRole("button", { name: "Fermer" }).first().click();
  await expect(row(page, PAYER.safe)).toBeVisible();
  await expect(row(page, PAYER.review)).toBeVisible();
  await expect(row(page, PAYER.unmatched)).toBeVisible();
  await expect(row(page, PAYER.debit)).toHaveCount(0);
  await expect(row(page, PAYER.safe).getByText("Sûre", { exact: true })).toBeVisible();
  await expect(row(page, PAYER.review).getByText("À vérifier", { exact: true })).toBeVisible();
  await expect(row(page, PAYER.unmatched).getByText("Sans correspondance", { exact: true })).toBeVisible();
  await expect(row(page, PAYER.review).getByText(`-${REVIEW_GAP_EUR.toFixed(2).replace(".", ",")}`)).toBeVisible();
  await shotRef(page, "05-2", "liste-apres-import");
});

test("05 #3 : la case d'une correspondance sûre est pré-cochée et un choix décoché survit à un rechargement", async ({ page }) => {
  await openBank(page);
  const box = page.getByRole("checkbox", { name: `Sélectionner le virement de ${PAYER.safe}` });
  await expect(box).toBeChecked();
  await shotRef(page, "05-3", "precochee");

  await box.uncheck();
  await expect(page.getByRole("button", { name: /Valider (les )?\d+ correspondances? sûres?/ })).toBeDisabled();

  // Le même fichier revient : tout est déjà importé, la liste se recharge, le choix reste.
  const dialog = await importCsv(page, [
    { payer: PAYER.safe, label: `Virement ${ctx.a.number}`, amount: ctx.a.ttc },
    { payer: PAYER.review, label: `Virement ${ctx.b.number}`, amount: ctx.b.ttc - REVIEW_GAP_EUR },
    { payer: PAYER.unmatched, label: "Virement divers sans numero", amount: UNMATCHED_EUR },
    { payer: PAYER.debit, label: "Loyer decembre", amount: DEBIT_EUR },
  ]);
  await expect(dialog.getByText("3 crédits lus")).toBeVisible();
  await expect(dialog.getByText("0 nouveau")).toBeVisible();
  await expect(dialog.getByText("3 déjà importés")).toBeVisible();
  await dialog.getByRole("button", { name: "Fermer" }).first().click();
  await expect(row(page, PAYER.safe)).toBeVisible();
  await expect(box).not.toBeChecked();
  await shotRef(page, "05-3", "decochee-apres-rechargement");

  await box.check();
  await expect(box).toBeChecked();
});

test("05 #4 : le lot valide la correspondance sûre après confirmation et la facture A est payée par virement", async ({ page }) => {
  await openBank(page);
  await page.getByRole("button", { name: "Valider 1 correspondance sûre" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Valider 1 correspondance sûre ?" });
  await expect(confirm.getByText(/Cette action est irréversible/)).toBeVisible();
  await shotRef(page, "05-4", "dialogue-lot");
  await confirm.getByRole("button", { name: "Valider", exact: true }).click();

  await expect(page.getByText("1 correspondance validée.")).toBeVisible();
  await expect(row(page, PAYER.safe)).toHaveCount(0);
  await shotRef(page, "05-4", "apres-lot");

  expect(await invoiceState(api, ctx.a.id)).toEqual({ status: "PAID", paymentMethod: "TRANSFER" });
  await page.goto(`/invoices/${ctx.a.id}`);
  await expect(page.getByText("Payée", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Payée le \d{2}\/\d{2}\/\d{4} · Virement/)).toBeVisible();
  await shotRef(page, "05-4", "facture-a-payee");
});

test("05 #5 : valider un crédit à vérifier nomme la facture, le total et l'écart ; annuler ne paie rien", async ({ page }) => {
  await openBank(page);
  await row(page, PAYER.review).getByRole("button", { name: "Valider", exact: true }).click();
  const confirm = page.getByRole("alertdialog", { name: `Marquer la facture ${ctx.b.number} payée ?` });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByText(eur(ctx.b.ttc - REVIEW_GAP_EUR))).toBeVisible();
  await expect(confirm.getByText(new RegExp(`Total de la facture : ${ctx.b.ttc.toFixed(2).replace(".", ",")}`))).toBeVisible();
  await expect(confirm.getByText(/Écart entre le virement et la facture : [-−]0,16\s*€/)).toBeVisible();
  await expect(confirm.getByText(/Cette action est irréversible/)).toBeVisible();
  await shotRef(page, "05-5", "dialogue-a-verifier-ecart");

  await confirm.getByRole("button", { name: "Annuler" }).click();
  await expect(confirm).toBeHidden();
  expect((await invoiceState(api, ctx.b.id)).status).toBe("ISSUED");
  await expect(row(page, PAYER.review)).toBeVisible();

  await row(page, PAYER.review).getByRole("button", { name: "Valider", exact: true }).click();
  await confirm.getByRole("button", { name: "Marquer payée" }).click();
  await expect(page.getByText("Virement validé, facture payée.")).toBeVisible();
  await expect(row(page, PAYER.review)).toHaveCount(0);
  expect(await invoiceState(api, ctx.b.id)).toEqual({ status: "PAID", paymentMethod: "TRANSFER" });
  await shotRef(page, "05-5", "apres-validation");
});

test("05 #6 : le choix d'une facture ne paie rien tant que la confirmation n'a pas eu lieu ; un crédit ignoré ne paie aucune facture", async ({ page }) => {
  await openBank(page);
  const unmatched = row(page, PAYER.unmatched);
  // Sans facture proposée ni choisie, aucun bouton « Valider » n'existe sur la ligne.
  await expect(unmatched.getByRole("button", { name: "Valider", exact: true })).toHaveCount(0);

  await unmatched.getByRole("combobox", { name: "Choisir une facture" }).click();
  await page.getByRole("option", { name: new RegExp(ctx.c.number) }).click();
  expect((await invoiceState(api, ctx.c.id)).status).toBe("ISSUED");
  await shotRef(page, "05-6", "facture-choisie-non-payee");

  await unmatched.getByRole("button", { name: "Valider", exact: true }).click();
  const confirm = page.getByRole("alertdialog", { name: `Marquer la facture ${ctx.c.number} payée ?` });
  await expect(confirm.getByText(eur(UNMATCHED_EUR))).toBeVisible();
  await expect(confirm.getByText(new RegExp(`Total de la facture : ${ctx.c.ttc.toFixed(2).replace(".", ",")}`))).toBeVisible();
  await shotRef(page, "05-6", "dialogue-facture-choisie");
  await confirm.getByRole("button", { name: "Marquer payée" }).click();
  await expect(page.getByText("Virement validé, facture payée.")).toBeVisible();
  await expect(row(page, PAYER.unmatched)).toHaveCount(0);
  expect(await invoiceState(api, ctx.c.id)).toEqual({ status: "PAID", paymentMethod: "TRANSFER" });

  // Second relevé : un crédit sans correspondance (à ignorer), un crédit pour la relance (laissé en attente) et un
  // crédit sûr pour le test de concurrence.
  const dialog = await importCsv(page, [
    { payer: PAYER.ignored, label: "Virement divers sans numero", amount: IGNORED_EUR },
    { payer: PAYER.pending, label: "Virement sans numero", amount: ctx.reminder.ttc },
    { payer: PAYER.race, label: `Virement ${ctx.race.number}`, amount: ctx.race.ttc },
  ]);
  await expect(dialog.getByText("3 nouveaux")).toBeVisible();
  await dialog.getByRole("button", { name: "Fermer" }).first().click();

  await row(page, PAYER.ignored).getByRole("button", { name: "Ignorer" }).click();
  await expect(page.getByText("Virement ignoré.")).toBeVisible();
  await expect(row(page, PAYER.ignored)).toHaveCount(0);
  await shotRef(page, "05-6", "apres-ignorer");

  await page.getByRole("combobox", { name: "Afficher" }).click();
  await page.getByRole("option", { name: "Ignorées" }).click();
  await expect(row(page, PAYER.ignored).getByText("Ignorée", { exact: true })).toBeVisible();
  // Aucune facture n'a bougé : le témoin, la relance et la facture de concurrence restent émises.
  for (const untouched of [ctx.d, ctx.reminder, ctx.race]) {
    expect((await invoiceState(api, untouched.id)).status).toBe("ISSUED");
  }
});

test("05 #7 : deux onglets sur le même crédit, le perdant reçoit le 409 et une seule facture est payée", async ({ page, browser }) => {
  const otherContext = await browser.newContext({ baseURL: BASE_URL, storageState: storageStatePath("owner") });
  const pageB = await otherContext.newPage();
  try {
    await openBank(page);
    await openBank(pageB);
    await expect(row(page, PAYER.race)).toBeVisible();
    await expect(row(pageB, PAYER.race)).toBeVisible();

    // A ouvre le dialogue, B confirme le même crédit, puis A confirme à son tour.
    await row(page, PAYER.race).getByRole("button", { name: "Valider", exact: true }).click();
    const confirmA = page.getByRole("alertdialog", { name: `Marquer la facture ${ctx.race.number} payée ?` });
    await expect(confirmA).toBeVisible();

    await row(pageB, PAYER.race).getByRole("button", { name: "Valider", exact: true }).click();
    await pageB.getByRole("alertdialog", { name: `Marquer la facture ${ctx.race.number} payée ?` })
      .getByRole("button", { name: "Marquer payée" })
      .click();
    await expect(pageB.getByText("Virement validé, facture payée.")).toBeVisible();
    expect(await invoiceState(api, ctx.race.id)).toEqual({ status: "PAID", paymentMethod: "TRANSFER" });

    const loserResponse = page.waitForResponse((res) => res.url().includes("/api/banking/transactions/") && res.url().endsWith("/confirm"));
    await confirmA.getByRole("button", { name: "Marquer payée" }).click();
    // Le serveur refuse bien le perdant en 409 avec le message du catalogue...
    const refused = await loserResponse;
    expect(refused.status()).toBe(409);
    expect(((await refused.json()) as { message: string }).message).toBe(MSG_NOT_CONFIRMABLE);
    // ...et l'écran doit le dire à l'owner : la ligne a disparu au rechargement, le toast d'erreur reste.
    await expect(page.getByText(MSG_NOT_CONFIRMABLE).first()).toBeVisible();
    await shotRef(page, "05-7", "409-onglet-perdant");
  } finally {
    await otherContext.close();
  }
  // Une seule facture payée parmi celles de la concurrence et de la relance.
  expect((await invoiceState(api, ctx.reminder.id)).status).toBe("ISSUED");
  expect((await invoiceState(api, ctx.d.id)).status).toBe("ISSUED");
});

test("05 #8 : la fraîcheur du relevé s'affiche dans les relances, jamais à l'envoi de la facture", async ({ page }) => {
  await page.goto(`/invoices/${ctx.reminder.id}`);
  const upTo = /Relevé bancaire pris en compte jusqu'au \d{2}\/\d{2}\/\d{4}/;

  // Relance manuelle : virement en attente d'abord (avec lien vers Banque), puis la date du relevé.
  await page.getByRole("button", { name: "Enregistrer une relance" }).click();
  const manual = page.getByRole("alertdialog", { name: "Enregistrer une relance ?" });
  await expect(manual.getByText(upTo)).toBeVisible();
  await expect(manual.getByText(/Virement reçu, à valider/)).toBeVisible();
  await expect(manual.getByRole("link", { name: "Ouvrir la page Banque" })).toHaveAttribute("href", "/banking");
  const manualText = (await manual.innerText()).replace(/\s+/g, " ");
  expect(manualText.indexOf("Virement reçu, à valider")).toBeLessThan(manualText.search(upTo));
  await shotRef(page, "05-8", "relance-manuelle");
  await manual.getByRole("button", { name: "Ne pas enregistrer la relance" }).click();

  // Relance par email.
  await page.getByRole("button", { name: "Relancer le client" }).click();
  const remind = page.getByRole("dialog", { name: `Relancer le client pour la facture ${ctx.reminder.number}` });
  await expect(remind.getByText(upTo)).toBeVisible();
  await expect(remind.getByText(/Virement reçu, à valider/)).toBeVisible();
  await expect(remind.getByRole("link", { name: "Ouvrir la page Banque" })).toBeVisible();
  const remindText = (await remind.innerText()).replace(/\s+/g, " ");
  expect(remindText.indexOf("Virement reçu, à valider")).toBeLessThan(remindText.search(upTo));
  await shotRef(page, "05-8", "relance-email");
  await remind.getByRole("button", { name: "Ne pas envoyer" }).click();

  // Envoi de la facture : aucun encart bancaire.
  await page.getByRole("button", { name: "Envoyer par email" }).click();
  const send = page.getByRole("dialog", { name: `Envoyer la facture ${ctx.reminder.number} par email` });
  await expect(send).toBeVisible();
  await expect(send.getByText(/Relevé bancaire/)).toHaveCount(0);
  await expect(send.getByText(/Virement reçu, à valider/)).toHaveCount(0);
  await expect(send.getByRole("link", { name: "Ouvrir la page Banque" })).toHaveCount(0);
  await shotRef(page, "05-8", "envoi-sans-encart");
});

for (const role of ["member", "viewer"] as const) {
  test.describe(`05 #9 : rôle ${role}`, () => {
    test.use({ storageState: storageStatePath(role) });

    test(`le ${role} ne voit ni l'import ni la validation et le serveur refuse ses écritures`, async ({ page }) => {
      await page.goto("/banking");
      await expect(page.getByRole("heading", { name: "Banque", level: 1 })).toBeVisible();
      await expect(page.getByRole("button", { name: "Importer un relevé" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Valider", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /Valider (les )?\d+ correspondances? sûres?/ })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Ignorer" })).toHaveCount(0);
      if (role === "viewer") await expect(page.getByText("Accès réservé")).toBeVisible();
      await shotRef(page, "05-9", `page-${role}`);

      // Le serveur reste l'autorité : écritures refusées, lecture refusée au viewer.
      const { reminder } = ctx;
      const confirm = await page.request.post("/api/banking/transactions/00000000-0000-4000-8000-000000000000/confirm", {
        data: { invoiceId: reminder.id },
      });
      expect(confirm.status()).toBe(403);
      const batch = await page.request.post("/api/banking/transactions/confirm-batch", {
        data: { ids: ["00000000-0000-4000-8000-000000000000"] },
      });
      expect(batch.status()).toBe(403);
      const ignore = await page.request.post("/api/banking/transactions/00000000-0000-4000-8000-000000000000/ignore");
      expect(ignore.status()).toBe(403);
      const list = await page.request.get("/api/banking/transactions");
      expect(list.status()).toBe(role === "viewer" ? 403 : 200);
      if (role === "viewer") expect(((await list.json()) as { message: string }).message).toBe(MSG_READ_FORBIDDEN);
      expect(seed().users[role].email).toContain(role);
    });
  });
}
