import { describe, expect, it } from "vitest";
import { renderOrgExportReadyEmail } from "./export-templates";

// Gabarit « Votre export de données est prêt » (plan 04-16, UI-SPEC Surface 11) : copie fixée par l'UI-SPEC,
// habillage « Kessel ». Le lien mène à la page authentifiée /settings/data : jamais d'URL de stockage ni de jeton.

const SETTINGS_URL = "https://kessel.example/settings/data";
// 2026-12-05 23:30 UTC = 06/12/2026 à Paris : la date affichée suit l'heure de Paris.
const EXPIRES_AT = new Date("2026-12-05T23:30:00.000Z");

describe("renderOrgExportReadyEmail", () => {
  const mail = renderOrgExportReadyEmail({ expiresAt: EXPIRES_AT, url: SETTINGS_URL });

  it("correspond au snapshot", () => {
    expect(mail.subject).toMatchSnapshot();
    expect(mail.html).toMatchSnapshot();
    expect(mail.text).toMatchSnapshot();
  });

  it("a pour objet « Votre export de données est prêt » sur une seule ligne", () => {
    expect(mail.subject).toBe("Votre export de données est prêt");
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });

  it("annonce la date d'expiration au format JJ/MM/AAAA, heure de Paris", () => {
    const sentence = "L'export de votre organisation est prêt. Connectez-vous pour le télécharger avant le 06/12/2026.";
    expect(mail.text).toContain(sentence);
    expect(mail.html).toContain(sentence.replace("'", "&#39;"));
  });

  it("porte un seul bouton « Télécharger l'export » vers la page authentifiée", () => {
    expect(mail.html).toContain("Télécharger l'export".replace("'", "&#39;"));
    expect(mail.html.match(/<a /g)).toHaveLength(1);
    expect(mail.html).toContain(`href="${SETTINGS_URL}"`);
    expect(mail.text).toContain(SETTINGS_URL);
  });

  it("n'expose aucun lien d'accès direct à l'archive : ni stockage, ni jeton, ni signature", () => {
    for (const body of [mail.html, mail.text]) {
      expect(body).not.toMatch(/token|X-Amz|minio|presign|\.zip|\/download/i);
      expect(body.match(/https?:\/\/[^\s"<]+/g)).toEqual(expect.arrayContaining([SETTINGS_URL]));
      expect(new Set(body.match(/https?:\/\/[^\s"<]+/g))).toEqual(new Set([SETTINGS_URL]));
    }
  });

  it("habille l'email en « Kessel »", () => {
    expect(mail.html).toContain("Kessel");
  });
});

describe("renderOrgExportReadyEmail en anglais", () => {
  const mail = renderOrgExportReadyEmail({ expiresAt: EXPIRES_AT, url: SETTINGS_URL }, "en");

  it("correspond au snapshot", () => {
    expect(mail.subject).toMatchSnapshot();
    expect(mail.html).toMatchSnapshot();
    expect(mail.text).toMatchSnapshot();
  });

  it("a un objet anglais, la date au format britannique et un html lang=en", () => {
    expect(mail.subject).toBe("Your data export is ready");
    expect(mail.text).toContain("Your organisation's export is ready. Sign in to download it before 06/12/2026.");
    expect(mail.html).toContain('<html lang="en">');
    expect(mail.text).not.toMatch(/Bonjour|Télécharger|export de votre/);
  });

  it("porte un seul bouton vers la page authentifiée", () => {
    expect(mail.html).toContain("Download the export");
    expect(mail.html.match(/<a /g)).toHaveLength(1);
    expect(mail.html).toContain(`href="${SETTINGS_URL}"`);
  });

  it("échappe une URL hostile dans le HTML", () => {
    const hostile = renderOrgExportReadyEmail({ expiresAt: EXPIRES_AT, url: 'https://kessel.example/x?a=<b>"' }, "en");

    expect(hostile.html).not.toContain("<b>");
    expect(hostile.html).toContain("&lt;b&gt;");
  });

  it("sans locale, le rendu est identique au rendu français explicite", () => {
    expect(renderOrgExportReadyEmail({ expiresAt: EXPIRES_AT, url: SETTINGS_URL })).toEqual(
      renderOrgExportReadyEmail({ expiresAt: EXPIRES_AT, url: SETTINGS_URL }, "fr"),
    );
  });
});
