import { expect, test, type Locator, type Page } from "@playwright/test";
import { mails, resetMails, seed, setMailerConfigured, storageStatePath } from "../fixtures/harness";
import { shot } from "../fixtures/shots";

// UAT v1.2 06 #1 (parcours facture complet) et 06 #4 (Factur-X FAILED puis « Régénérer ») rejoués sur le code final
// de la phase : lien de paiement expirable, envoi par email (faux mailer), relance, rôles, SMTP absent.
// Le chemin Factur-X DONE (service Python réel) est vérifié au plan 01-20.

const INVOICE_NUMBER = /FA-\d{4}-\d{4}/;
const CREDIT_NOTE_NUMBER = /AV-\d{4}-\d{4}/;
const OWNER_ONLY = "Réservé au propriétaire de l'organisation.";
const SLOW_UI_TIMEOUT_MS = 15_000;
const JOURNEY_TIMEOUT_MS = 240_000;

async function toastText(page: Page, pattern: RegExp): Promise<string> {
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: pattern }).first();
  await expect(toast).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  return (await toast.textContent()) ?? "";
}

// La liste pagine par 25, la plus récente d'abord : les specs qui tournent avant (acomptes, transmission PA) créent des
// factures dans l'org du seed et repoussent les factures du seed au-delà de la page 1. On parcourt les pages.
async function expectListed(page: Page, number: string): Promise<void> {
  const link = page.getByRole("link", { name: number });
  const pagination = page.getByRole("navigation", { name: "Pagination" });
  const next = pagination.getByRole("button", { name: "Suivant" });
  // La pagination n'existe qu'une fois la liste chargée : attendre au moins une ligne de facture.
  await expect(page.getByRole("link", { name: /^(FA|AV)-\d{4}-\d{4}$/ }).first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
  // Sans pagination, une seule page : la facture doit y être.
  if ((await pagination.count()) === 0) {
    await expect(link).toBeVisible();
    return;
  }
  const indicator = pagination.getByText(/^Page \d+ sur \d+$/);
  for (;;) {
    if (await link.isVisible()) return;
    const current = (await indicator.textContent()) ?? "";
    const [, pageNumber, total] = /Page (\d+) sur (\d+)/.exec(current) ?? [];
    if (!pageNumber || pageNumber === total) break;
    await next.click();
    // Attendre le rendu de la page suivante avant de chercher, sinon la boucle saute des pages.
    await expect(indicator).toHaveText(`Page ${Number(pageNumber) + 1} sur ${total}`);
  }
  await expect(link).toBeVisible();
}

async function expectDisabledWithReason(button: Locator, reasonId: string, page: Page, reason: string): Promise<void> {
  await expect(button).toBeDisabled();
  await expect(page.locator(`#${reasonId}`)).toContainText(reason);
}

test.describe("owner", () => {
  test.use({ storageState: storageStatePath("owner") });

  test("06 #1 : liste, création (budget + temps + ligne libre), émission, PDF, Factur-X FAILED, lien, email, avoir", async ({
    page,
  }) => {
    test.setTimeout(JOURNEY_TIMEOUT_MS);
    const data = seed();

    // Liste : filtre par statut, tri par échéance.
    await page.goto("/invoices");
    await expect(page.getByRole("heading", { name: "Factures" })).toBeVisible();
    await expect(page.getByRole("table")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    for (const invoice of Object.values(data.invoices)) {
      await page.goto("/invoices");
      await expectListed(page, invoice.number);
    }
    await page.goto("/invoices");
    await expect(page.getByRole("heading", { name: "Factures" })).toBeVisible();
    await shot(page, 1, "liste-factures");

    await page.locator("#invoice-filter-status").click();
    await page.getByRole("option", { name: "En retard" }).click();
    await expect(page.getByRole("link", { name: data.invoices.overdue.number })).toBeVisible();
    await expect(page.getByRole("link", { name: data.invoices.payable.number })).toHaveCount(0);
    await shot(page, 1, "liste-filtre-en-retard");
    await page.goto("/invoices");

    const dueHeader = page.getByRole("columnheader", { name: /Échéance/ });
    await dueHeader.getByRole("button").click();
    await expect(dueHeader).toHaveAttribute("aria-sort", "ascending");
    await dueHeader.getByRole("button").click();
    await expect(dueHeader).toHaveAttribute("aria-sort", "descending");

    // Création : budget + temps approuvé + ligne libre.
    await page.getByRole("button", { name: "Nouvelle facture" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await shot(page, 1, "dialogue-nouvelle-facture");
    await page.keyboard.press("Escape");

    await page.goto(`/invoices/new?projectId=${data.projectId}`);
    await expect(page.getByRole("heading", { name: "Nouvelle facture" })).toBeVisible();
    await page.getByRole("checkbox", { name: "Inclure les lignes du budget" }).check();
    await expect(page.getByText("2 saisies sélectionnées")).toBeVisible();
    await page.getByRole("button", { name: "Ajouter une ligne libre" }).click();
    await page.getByLabel("Description", { exact: true }).fill("Frais de déplacement");
    await page.getByLabel("Prix unitaire HT").fill("45");
    await shot(page, 1, "composition");
    await page.getByRole("button", { name: "Créer le brouillon" }).click();
    await expect(page).toHaveURL(/\/invoices\/[0-9a-f-]{36}$/);
    await toastText(page, /Brouillon créé\./);
    const invoiceUrl = page.url();
    await shot(page, 1, "brouillon");

    // Émission (checklist légale complète : aucune donnée manquante).
    await page.getByRole("button", { name: "Émettre la facture" }).click();
    await page
      .getByRole("alertdialog", { name: "Émettre cette facture ?" })
      .getByRole("button", { name: "Émettre la facture" })
      .click();
    const issued = await toastText(page, /^Facture FA-\d{4}-\d{4} émise\.$/);
    const number = issued.match(INVOICE_NUMBER)?.[0] ?? "";
    expect(number).not.toBe("");
    await expect(page.getByText(number).first()).toBeVisible();
    await shot(page, 1, "facture-emise");

    // PDF : téléchargement réel (rendu Chromium côté API).
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Télécharger le PDF" }).click();
    expect((await download).suggestedFilename()).toMatch(/\.pdf$/i);

    const facturx = page.locator("section").filter({ has: page.getByRole("heading", { name: "Factur-X", exact: true }) });
    if (process.env.FACTURX_URL) {
      // Service Factur-X présent (CI depuis la phase 07) : le fichier est généré et téléchargeable.
      await expect(page.getByRole("button", { name: "Télécharger le Factur-X" }).first()).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      await shot(page, 4, "facturx-genere");
    } else {
      // 06 #4 (chemin FAILED) : service Factur-X absent -> échec visible, émission non affectée, bouton owner « Régénérer ».
      await expect(facturx.getByText("Échec")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
      await expect(facturx.getByText("La génération a échoué. L'émission de la facture n'est pas affectée.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Télécharger le Factur-X" })).toHaveCount(0);
      await shot(page, 4, "facturx-echec");
      await facturx.getByRole("button", { name: "Régénérer le Factur-X" }).click();
      await toastText(page, /Impossible de régénérer le Factur-X\. Réessayez\.|Factur-X régénéré\./);
      await expect(facturx.getByRole("button", { name: "Régénérer le Factur-X" })).toBeEnabled();
      await shot(page, 4, "facturx-regeneration-sans-service");
    }

    // Lien de paiement : mention « Valable jusqu'au », fermeture sans copie.
    await page.getByRole("button", { name: "Créer le lien de paiement" }).click();
    const linkDialog = page.getByRole("dialog", { name: "Lien de paiement" });
    await expect(linkDialog.getByLabel("Lien de paiement")).toHaveValue(/\/pay\//);
    await expect(linkDialog.getByText(/^Valable jusqu'au \d{2}\/\d{2}\/\d{4}\.$/)).toBeVisible();
    await shot(page, 1, "lien-de-paiement");
    await linkDialog.getByRole("button", { name: "Fermer sans copier" }).click();
    await expect(linkDialog).toHaveCount(0);

    // Envoi par email : destinataire pré-rempli, message capté par le faux mailer.
    await resetMails();
    await page.getByRole("button", { name: "Envoyer par email" }).click();
    const sendDialog = page.getByRole("dialog", { name: `Envoyer la facture ${number} par email` });
    await expect(sendDialog.getByLabel("Destinataire")).toHaveValue(data.clientEmail);
    await shot(page, 1, "dialogue-envoi-email");
    await sendDialog.getByRole("button", { name: "Envoyer l'email" }).click();
    await toastText(page, new RegExp(`^Facture ${number} envoyée à ${data.clientEmail}\\.$`));
    const sent = (await mails()).filter((m) => m.kind === "invoice");
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(data.clientEmail);
    expect(sent[0].subject).toContain(number);

    // Avoir : confirmation destructive, nouvelle pièce AV-, la facture d'origine n'est plus avoirable.
    await page.getByRole("button", { name: "Créer un avoir" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Créer l'avoir", exact: true }).click();
    const credit = await toastText(page, /^Avoir AV-\d{4}-\d{4} créé\./);
    expect(credit).toMatch(CREDIT_NOTE_NUMBER);
    await page.goto(invoiceUrl);
    await expect(page.getByRole("button", { name: "Créer un avoir" })).toBeDisabled();
    await shot(page, 1, "avoir-cree");
  });

  test("06 #1 : relance par email puis relance enregistrée sur une facture en retard", async ({ page }) => {
    const data = seed();
    const { overdue } = data.invoices;
    await resetMails();
    await page.goto(`/invoices/${overdue.id}`);
    await expect(page.getByText("En retard").first()).toBeVisible();

    await page.getByRole("button", { name: "Relancer le client" }).click();
    const dialog = page.getByRole("dialog", { name: `Relancer le client pour la facture ${overdue.number}` });
    await expect(dialog.getByLabel("Destinataire")).toHaveValue(data.clientEmail);
    await shot(page, 1, "dialogue-relance-email");
    await dialog.getByRole("button", { name: "Envoyer la relance" }).click();
    await toastText(page, new RegExp(`^Relance envoyée à ${data.clientEmail}\\.$`));
    const reminders = (await mails()).filter((m) => m.kind === "reminder");
    expect(reminders).toHaveLength(1);
    expect(reminders[0].to).toBe(data.clientEmail);

    await page.getByRole("button", { name: "Enregistrer une relance" }).click();
    await page
      .getByRole("alertdialog", { name: "Enregistrer une relance ?" })
      .getByRole("button", { name: "Enregistrer la relance", exact: true })
      .click();
    await toastText(page, /Relance enregistrée \(\d+\)\./);
    await shot(page, 1, "relance-enregistree");
  });

  test("06 #1 : SMTP non configuré -> envois désactivés, copie du lien et relance enregistrée toujours possibles", async ({
    page,
  }) => {
    const { overdue } = seed().invoices;
    await setMailerConfigured(false);
    try {
      await page.goto(`/invoices/${overdue.id}`);
      await expectDisabledWithReason(
        page.getByRole("button", { name: "Envoyer par email" }),
        "send-email-disabled-reason",
        page,
        "SMTP non configuré",
      );
      await expectDisabledWithReason(
        page.getByRole("button", { name: "Relancer le client" }),
        "send-reminder-disabled-reason",
        page,
        "SMTP non configuré",
      );
      await expect(page.getByRole("button", { name: "Enregistrer une relance" })).toBeEnabled();
      await shot(page, 1, "smtp-non-configure");

      await page.getByRole("button", { name: "Créer le lien de paiement" }).click();
      const linkDialog = page.getByRole("dialog", { name: "Lien de paiement" });
      await expect(linkDialog.getByLabel("Lien de paiement")).toHaveValue(/\/pay\//);
      await expect(linkDialog.getByRole("button", { name: "Copier le lien" })).toBeEnabled();
    } finally {
      await setMailerConfigured(true);
    }
  });
});

test.describe("member", () => {
  test.use({ storageState: storageStatePath("member") });

  test("06 #1 : les actions réservées au propriétaire sont désactivées avec leur raison", async ({ page }) => {
    const { payable } = seed().invoices;
    await page.goto(`/invoices/${payable.id}`);
    await expect(page.getByRole("button", { name: "Créer le lien de paiement" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Envoyer par email" })).toBeEnabled();
    await expectDisabledWithReason(
      page.getByRole("button", { name: "Créer un avoir" }),
      "credit-note-disabled-reason",
      page,
      OWNER_ONLY,
    );
    await expectDisabledWithReason(
      page.getByRole("button", { name: "Marquer comme payée" }),
      "mark-paid-disabled-reason",
      page,
      OWNER_ONLY,
    );
    await expect(page.getByRole("button", { name: "Régénérer le Factur-X" })).toHaveCount(0);
    await shot(page, 1, "role-member");
  });
});

test.describe("viewer", () => {
  test.use({ storageState: storageStatePath("viewer") });

  test("06 #1 : aucune action d'écriture pour un lecteur", async ({ page }) => {
    const { payable } = seed().invoices;
    await page.goto("/invoices");
    await expect(page.getByRole("table")).toBeVisible({ timeout: SLOW_UI_TIMEOUT_MS });
    await expectListed(page, payable.number);
    await expect(page.getByRole("button", { name: "Nouvelle facture" })).toHaveCount(0);

    await page.goto(`/invoices/${payable.id}`);
    await expect(page.getByText(payable.number).first()).toBeVisible();
    for (const name of [
      "Créer le lien de paiement",
      "Envoyer par email",
      "Enregistrer une relance",
      "Régénérer le Factur-X",
    ]) {
      await expect(page.getByRole("button", { name })).toHaveCount(0);
    }
    await shot(page, 1, "role-viewer");
  });
});
