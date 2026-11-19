import { describe, expect, it } from "vitest";
import {
  renderDepositDraftAlertEmail,
  renderInvoiceEmail,
  renderPortalEmail,
  renderReminderEmail,
  renderTestEmail,
} from "./templates";
import type { MailLocale } from "./mail-helpers";

const branding = { orgName: "Acme", logo: "https://acme.test/logo.png", brandColor: "#1d4ed8" };
const invoiceData = {
  branding,
  invoiceNumber: "FA-2026-0001",
  amountTtcCents: 123450,
  dueDate: new Date("2026-12-31T12:00:00Z"),
  payUrl: "https://app.test/pay/tok",
  payLinkExpiresAt: new Date("2027-01-30T12:00:00Z"),
};
const portalData = { branding, portalUrl: "https://app.test/portal/tok" };

const LOCALES: MailLocale[] = ["fr", "en"];

describe.each(LOCALES)("snapshots (%s)", (locale) => {
  it("test", () => {
    const m = renderTestEmail({ branding }, locale);
    expect(m.html).toMatchSnapshot();
    expect(m.text).toMatchSnapshot();
  });
  it("facture", () => {
    const m = renderInvoiceEmail(invoiceData, locale);
    expect(m.html).toMatchSnapshot();
    expect(m.text).toMatchSnapshot();
  });
  it("relance", () => {
    const m = renderReminderEmail(invoiceData, locale);
    expect(m.html).toMatchSnapshot();
    expect(m.text).toMatchSnapshot();
  });
  it("portail", () => {
    const m = renderPortalEmail(portalData, locale);
    expect(m.html).toMatchSnapshot();
    expect(m.text).toMatchSnapshot();
  });
});

describe("renderInvoiceEmail", () => {
  it("FR : objet, repli de lien et validité", () => {
    const m = renderInvoiceEmail(invoiceData, "fr");
    expect(m.subject).toBe("Facture FA-2026-0001 de Acme");
    expect(m.text).toContain("Si le bouton ne fonctionne pas, copiez ce lien : https://app.test/pay/tok");
    expect(m.text).toContain("Ce lien de paiement est valable jusqu'au 30/01/2027.");
    expect(m.html).toContain("Payer la facture");
  });

  it("sans payUrl : ni CTA, ni mention de lien, ni URL", () => {
    for (const locale of LOCALES) {
      const m = renderInvoiceEmail({ ...invoiceData, payUrl: null, payLinkExpiresAt: null }, locale);
      expect(m.html).not.toMatch(/Payer la facture|Pay invoice/);
      expect(m.text).not.toMatch(/lien|link|https:\/\/app\.test/);
      expect(m.html).not.toContain("app.test/pay");
    }
  });

  it("sans échéance : pas de 'à régler avant'", () => {
    const m = renderInvoiceEmail({ ...invoiceData, dueDate: null }, "fr");
    expect(m.text).not.toContain("à régler avant");
    expect(m.text).toContain("FA-2026-0001");
  });
});

describe("autres gabarits", () => {
  it("relance EN : objet", () => {
    expect(renderReminderEmail(invoiceData, "en").subject).toBe(
      "Reminder: invoice FA-2026-0001 awaiting payment",
    );
  });

  it("portail FR : objet et CTA", () => {
    const m = renderPortalEmail(portalData, "fr");
    expect(m.subject).toBe("Votre accès au portail de Acme");
    expect(m.html).toContain("Accéder au portail");
  });

  it("test FR : objet, seul gabarit citant Kessel", () => {
    expect(renderTestEmail({ branding }, "fr").subject).toBe("Email de test Kessel");
    for (const m of [
      renderInvoiceEmail(invoiceData, "fr"),
      renderReminderEmail(invoiceData, "en"),
      renderPortalEmail(portalData, "fr"),
    ]) {
      expect(m.subject + m.html + m.text).not.toContain("Kessel");
    }
  });
});

describe("sécurité du HTML", () => {
  const evil = { ...branding, orgName: "<img src=x onerror=alert(1)>" };

  it("échappe le nom d'agence ; le texte brut le garde tel quel", () => {
    const m = renderPortalEmail({ ...portalData, branding: evil }, "fr");
    expect(m.html).toContain("&lt;img");
    expect(m.html).not.toContain("<img src=x");
    expect(m.text).toContain("<img src=x onerror=alert(1)>");
  });

  it("échappe l'URL du CTA", () => {
    const m = renderPortalEmail({ ...portalData, portalUrl: 'https://a.test/"><script>x</script>' }, "fr");
    expect(m.html).not.toContain("<script>");
  });

  it("structure : lang, largeur, logo et repli sans logo", () => {
    const withLogo = renderPortalEmail(portalData, "en");
    expect(withLogo.html).toContain('<html lang="en">');
    expect(withLogo.html).toContain("max-width: 560px");
    expect(withLogo.html).toContain('src="https://acme.test/logo.png"');
    expect(withLogo.html).toContain('alt="Acme"');

    const noLogo = renderPortalEmail({ ...portalData, branding: { ...branding, logo: "http://x.fr/l.png" } }, "fr");
    expect(noLogo.html).not.toContain("<img");
    expect(noLogo.html).toContain("Acme");
  });

  it("couleur invalide ignorée", () => {
    const m = renderPortalEmail({ ...portalData, branding: { ...branding, brandColor: "red;x" } }, "fr");
    expect(m.html).toContain("#0f172a");
    expect(m.html).not.toContain("red;x");
  });
});


describe("renderDepositDraftAlertEmail (D-02, D-04)", () => {
  const alertData = {
    branding,
    draftUrl: "https://app.test/invoices/6f1c0d52-0000-4000-8000-000000000001",
    missing: [
      { scope: "seller", field: "siret" },
      { scope: "buyer", field: "siret" },
      { scope: "invoice", field: "client" },
    ] as const,
  };

  it("FR : objet, paiement enregistré, libellés des champs, bouton vers le brouillon", () => {
    const m = renderDepositDraftAlertEmail(alertData, "fr");
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.text).toContain("paiement");
    expect(m.text).toContain("enregistré");
    expect(m.text).toContain("SIRET de votre organisation (14 chiffres)");
    expect(m.text).toContain("SIRET du client (14 chiffres, entité publique)");
    expect(m.text).toContain("Aucun client rattaché");
    expect(m.html).toContain('href="https://app.test/invoices/6f1c0d52-0000-4000-8000-000000000001"');
  });

  it("EN : libellés anglais, aucun libellé français", () => {
    const m = renderDepositDraftAlertEmail(alertData, "en");
    expect(m.html).toContain('<html lang="en">');
    expect(m.text).toContain("payment");
    expect(m.text).not.toContain("Aucun client rattaché");
    expect(m.text).not.toContain("SIRET de votre organisation");
  });

  it("échappe le nom d'agence et l'URL du bouton", () => {
    const m = renderDepositDraftAlertEmail(
      { ...alertData, branding: { ...branding, orgName: "<b>x</b>" }, draftUrl: 'https://a.test/"><script>x</script>' },
      "fr",
    );
    expect(m.html).not.toContain("<script>");
    expect(m.html).not.toContain("<b>x</b>");
  });
});
