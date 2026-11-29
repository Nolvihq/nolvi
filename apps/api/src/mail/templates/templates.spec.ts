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
  it("facture d'acompte", () => {
    const m = renderInvoiceEmail(
      {
        ...invoiceData,
        depositCollectedAt: new Date("2026-03-15T10:00:00Z"),
        dueDate: null,
        payUrl: null,
        payLinkExpiresAt: null,
      },
      locale,
    );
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

describe("renderInvoiceEmail : facture d'acompte (G-03-6, D-19)", () => {
  const depositData = {
    ...invoiceData,
    depositCollectedAt: new Date("2026-03-15T10:00:00Z"),
    dueDate: null,
    payUrl: null,
    payLinkExpiresAt: null,
  };

  it("FR : objet, réglée le, aucun paiement attendu, PDF joint, ni échéance ni bouton de paiement", () => {
    const m = renderInvoiceEmail(depositData, "fr");
    expect(m.subject).toBe("Facture d'acompte FA-2026-0001 de Acme");
    expect(m.text).toContain("Acme vous a envoyé la facture d'acompte FA-2026-0001 de");
    expect(m.text).toContain(", réglée le 15/03/2026. Aucun paiement n'est attendu.");
    expect(m.text).toContain("La facture est jointe à cet email (PDF).");
    expect(m.text).not.toContain("à régler avant");
    expect(m.html).not.toContain("Payer la facture");
  });

  it("EN : objet, paid on, no payment due, aucun mot français du corps", () => {
    const m = renderInvoiceEmail(depositData, "en");
    expect(m.subject).toBe("Deposit invoice FA-2026-0001 from Acme");
    expect(m.text).toContain("sent you deposit invoice FA-2026-0001 for");
    expect(m.text).toContain("paid on 15/03/2026. No payment is due.");
    expect(m.text).not.toContain("vous a envoyé");
    expect(m.text).not.toContain("Aucun paiement");
  });

  it("depositCollectedAt absent ou null : gabarit générique", () => {
    const generic = renderInvoiceEmail(invoiceData, "fr");
    expect(renderInvoiceEmail({ ...invoiceData, depositCollectedAt: null }, "fr")).toEqual(generic);
    expect(renderInvoiceEmail({ ...invoiceData, depositCollectedAt: undefined }, "fr")).toEqual(generic);
    expect(generic.subject).toBe("Facture FA-2026-0001 de Acme");
  });

  it("la relance n'utilise jamais la branche acompte", () => {
    const m = renderReminderEmail(depositData, "fr");
    expect(m.subject).toBe("Rappel : facture FA-2026-0001 en attente de paiement");
    expect(m.text).not.toContain("Aucun paiement n'est attendu.");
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
    rateFallback: null,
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

  it("sans origine configurée (draftUrl null) : ni bouton, ni lien de repli, ni chemin relatif, texte conservé (03 WR-04)", () => {
    for (const locale of LOCALES) {
      const withUrl = renderDepositDraftAlertEmail(alertData, locale);
      const m = renderDepositDraftAlertEmail({ ...alertData, draftUrl: null }, locale);
      expect(m.html).not.toContain("href");
      expect(m.html).not.toContain("/invoices/");
      expect(m.text).not.toContain("/invoices/");
      expect(m.text).not.toMatch(/https?:/);
      expect(m.subject).toBe(withUrl.subject);
      expect(m.text).toContain("SIRET");
    }
    const fr = renderDepositDraftAlertEmail({ ...alertData, draftUrl: null }, "fr");
    expect(fr.html).toMatchSnapshot();
    expect(fr.text).toMatchSnapshot();
  });

  it("échappe le nom d'agence et l'URL du bouton", () => {
    const m = renderDepositDraftAlertEmail(
      { ...alertData, branding: { ...branding, orgName: "<b>x</b>" }, draftUrl: 'https://a.test/"><script>x</script>' },
      "fr",
    );
    expect(m.html).not.toContain("<script>");
    expect(m.html).not.toContain("<b>x</b>");
  });

  it("identité seule, rateFallback null : aucune mention du taux", () => {
    for (const locale of LOCALES) {
      const m = renderDepositDraftAlertEmail(alertData, locale);
      expect(m.text).not.toMatch(/taux par défaut|default rate/);
    }
  });

  describe("repli au taux par défaut (G-03-10, WR-07)", () => {
    const fallbackData = { ...alertData, missing: [] as const, rateFallback: { vatRate: 0.2 } };

    it("FR, identité complète : objet, taux, consigne, aucun libellé de champ, bouton", () => {
      const m = renderDepositDraftAlertEmail(fallbackData, "fr");
      expect(m.subject).toBe("Acompte encaissé : vérifiez le taux de TVA de sa facture");
      expect(m.text).toContain("taux par défaut de votre organisation (20 %)");
      expect(m.text).toContain("Vérifiez ce taux avant d'émettre la facture.");
      expect(m.text).not.toContain("SIRET");
      expect(m.text).not.toContain("Complétez ces informations");
      expect(m.html).toContain('href="https://app.test/invoices/6f1c0d52-0000-4000-8000-000000000001"');
    });

    it("EN, identité complète : objet, taux, consigne", () => {
      const m = renderDepositDraftAlertEmail(fallbackData, "en");
      expect(m.subject).toBe("Deposit received: check the VAT rate of its invoice");
      expect(m.text).toContain("(20%)");
      expect(m.text).toContain("Check this rate before issuing the invoice.");
      expect(m.text).not.toContain("Vérifiez");
    });

    it("taux décimal : 5,5 % en FR, 5.5% en EN", () => {
      const data = { ...fallbackData, rateFallback: { vatRate: 0.055 } };
      expect(renderDepositDraftAlertEmail(data, "fr").text).toContain("(5,5 %)");
      expect(renderDepositDraftAlertEmail(data, "en").text).toContain("(5.5%)");
    });

    it("identité incomplète ET repli : objet d'identité, libellés, puis paragraphe du taux", () => {
      const both = { ...alertData, rateFallback: { vatRate: 0.2 } };
      const fr = renderDepositDraftAlertEmail(both, "fr");
      const identityOnly = renderDepositDraftAlertEmail(alertData, "fr");
      expect(fr.subject).toBe(identityOnly.subject);
      expect(fr.text).toContain("SIRET de votre organisation (14 chiffres)");
      expect(fr.text).toContain(
        "La TVA a aussi été calculée au taux par défaut de votre organisation (20 %), car le budget du projet n'a pas pu être lu. Vérifiez ce taux avant d'émettre la facture.",
      );
      expect(fr.text.indexOf("Aucun client rattaché")).toBeLessThan(fr.text.indexOf("La TVA a aussi"));
      const en = renderDepositDraftAlertEmail(both, "en");
      expect(en.text).toContain(
        "VAT was also calculated at your organisation's default rate (20%), because the project budget could not be read. Check this rate before issuing the invoice.",
      );
    });

    it("échappe le nom d'agence et l'URL du bouton dans la variante de repli", () => {
      const m = renderDepositDraftAlertEmail(
        { ...fallbackData, branding: { ...branding, orgName: "<b>x</b>" }, draftUrl: 'https://a.test/"><script>x</script>' },
        "fr",
      );
      expect(m.html).not.toContain("<script>");
      expect(m.html).not.toContain("<b>x</b>");
      expect(m.subject).not.toMatch(/[\r\n]/);
    });
  });
});
