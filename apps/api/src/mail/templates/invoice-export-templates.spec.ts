import { describe, expect, it } from "vitest";
import {
  formatPeriodLabel,
  renderInvoicesMonthlyAttachmentEmail,
  renderInvoicesMonthlyLinkEmail,
} from "./invoice-export-templates";

// Gabarits de l'export mensuel des factures (plan 04-18, UI-SPEC Surface 11, D-20) : copie fixée par l'UI-SPEC,
// habillage « Kessel ». Les deux variantes rappellent que Kessel n'est pas l'archive légale de l'owner.

const SETTINGS_URL = "https://kessel.example/settings/data";
// 2026-12-05 23:30 UTC = 06/12/2026 à Paris : la date affichée suit l'heure de Paris.
const EXPIRES_AT = new Date("2026-12-05T23:30:00.000Z");
const LEGAL_SENTENCE = "Kessel n'est pas votre archive légale.";
const escapeApostrophe = (text: string): string => text.replace(/'/g, "&#39;");

describe("formatPeriodLabel", () => {
  it("écrit le mois en toutes lettres et l'année", () => {
    expect(formatPeriodLabel("2026-11")).toBe("novembre 2026");
    expect(formatPeriodLabel("2027-01")).toBe("janvier 2027");
    expect(formatPeriodLabel("2026-08")).toBe("août 2026");
  });
});

describe("renderInvoicesMonthlyAttachmentEmail", () => {
  const mail = renderInvoicesMonthlyAttachmentEmail({ periodLabel: "novembre 2026" });

  it("correspond au snapshot", () => {
    expect(mail.subject).toMatchSnapshot();
    expect(mail.html).toMatchSnapshot();
    expect(mail.text).toMatchSnapshot();
  });

  it("a pour objet « Vos factures de novembre 2026 » sur une seule ligne", () => {
    expect(mail.subject).toBe("Vos factures de novembre 2026");
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });

  it("annonce la pièce jointe et rappelle que Kessel n'est pas l'archive légale", () => {
    const sentence =
      "Vous trouverez en pièce jointe les factures, avoirs et factures d'acompte émis en novembre 2026 (PDF et Factur-X). Conservez cette archive : Kessel n'est pas votre archive légale.";
    expect(mail.text).toContain(sentence);
    expect(mail.html).toContain(escapeApostrophe(sentence));
  });

  it("ne porte ni bouton ni lien", () => {
    expect(mail.html).not.toMatch(/<a /);
    expect(mail.text).not.toMatch(/https?:\/\//);
  });

  it("habille l'email en « Kessel »", () => {
    expect(mail.html).toContain("Kessel");
  });
});

describe("renderInvoicesMonthlyLinkEmail", () => {
  const mail = renderInvoicesMonthlyLinkEmail({
    periodLabel: "novembre 2026",
    expiresAt: EXPIRES_AT,
    url: SETTINGS_URL,
  });

  it("correspond au snapshot", () => {
    expect(mail.subject).toMatchSnapshot();
    expect(mail.html).toMatchSnapshot();
    expect(mail.text).toMatchSnapshot();
  });

  it("a pour objet « Vos factures de novembre 2026 »", () => {
    expect(mail.subject).toBe("Vos factures de novembre 2026");
  });

  it("explique que l'archive est trop volumineuse et donne la date d'expiration JJ/MM/AAAA, heure de Paris", () => {
    const sentence =
      "L'archive de vos factures de novembre 2026 est trop volumineuse pour être jointe. Connectez-vous pour la télécharger avant le 06/12/2026.";
    expect(mail.text).toContain(sentence);
    expect(mail.html).toContain(escapeApostrophe(sentence));
  });

  it("rappelle que Kessel n'est pas l'archive légale", () => {
    expect(mail.text).toContain(LEGAL_SENTENCE);
    expect(mail.html).toContain(escapeApostrophe(LEGAL_SENTENCE));
  });

  it("porte un seul bouton « Télécharger l'archive » vers la page authentifiée, sans lien porteur", () => {
    expect(mail.html).toContain(escapeApostrophe("Télécharger l'archive"));
    expect(mail.html.match(/<a /g)).toHaveLength(1);
    for (const body of [mail.html, mail.text]) {
      expect(body).not.toMatch(/token|X-Amz|minio|presign|\.zip|\/download/i);
      expect(new Set(body.match(/https?:\/\/[^\s"<]+/g))).toEqual(new Set([SETTINGS_URL]));
    }
  });
});

describe("formatPeriodLabel selon la langue", () => {
  it("écrit le mois en anglais britannique quand la langue est en", () => {
    expect(formatPeriodLabel("2026-10", "en")).toBe("October 2026");
    expect(formatPeriodLabel("2027-01", "en")).toBe("January 2027");
  });

  it("garde le français pour fr et par défaut", () => {
    expect(formatPeriodLabel("2026-10", "fr")).toBe("octobre 2026");
    expect(formatPeriodLabel("2026-10")).toBe("octobre 2026");
  });
});

describe("renderInvoicesMonthlyAttachmentEmail en anglais", () => {
  const mail = renderInvoicesMonthlyAttachmentEmail({ periodLabel: "October 2026" }, "en");

  it("correspond au snapshot", () => {
    expect(mail.subject).toMatchSnapshot();
    expect(mail.html).toMatchSnapshot();
    expect(mail.text).toMatchSnapshot();
  });

  it("a un objet et un corps anglais, avec le rappel d'archive légale", () => {
    expect(mail.subject).toBe("Your invoices for October 2026");
    expect(mail.text).toContain(
      "Attached are the invoices, credit notes and deposit invoices issued in October 2026 (PDF and Factur-X). Keep this archive: Kessel is not your legal archive.",
    );
    expect(mail.html).toContain('<html lang="en">');
    expect(mail.html).not.toMatch(/<a /);
  });

  it("échappe une période hostile dans le HTML", () => {
    const hostile = renderInvoicesMonthlyAttachmentEmail({ periodLabel: "<b>x</b>" }, "en");

    expect(hostile.html).not.toContain("<b>");
    expect(hostile.html).toContain("&lt;b&gt;");
  });
});

describe("renderInvoicesMonthlyLinkEmail en anglais", () => {
  const mail = renderInvoicesMonthlyLinkEmail(
    { periodLabel: "October 2026", expiresAt: EXPIRES_AT, url: SETTINGS_URL },
    "en",
  );

  it("correspond au snapshot", () => {
    expect(mail.subject).toMatchSnapshot();
    expect(mail.html).toMatchSnapshot();
    expect(mail.text).toMatchSnapshot();
  });

  it("explique que l'archive est trop volumineuse, avec la date britannique et le rappel d'archive légale", () => {
    expect(mail.text).toContain(
      "The archive of your invoices for October 2026 is too large to attach. Sign in to download it before 06/12/2026.",
    );
    expect(mail.text).toContain("Keep this archive: Kessel is not your legal archive.");
    expect(mail.html).toContain("Download the archive");
    expect(mail.html.match(/<a /g)).toHaveLength(1);
  });

  it("sans locale, le rendu est identique au rendu français explicite", () => {
    const data = { periodLabel: "octobre 2026", expiresAt: EXPIRES_AT, url: SETTINGS_URL };

    expect(renderInvoicesMonthlyLinkEmail(data)).toEqual(renderInvoicesMonthlyLinkEmail(data, "fr"));
    expect(renderInvoicesMonthlyAttachmentEmail({ periodLabel: "octobre 2026" })).toEqual(
      renderInvoicesMonthlyAttachmentEmail({ periodLabel: "octobre 2026" }, "fr"),
    );
  });
});
