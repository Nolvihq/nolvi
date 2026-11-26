import { describe, expect, it } from "vitest";
import { renderMembershipRemovedEmail } from "./membership-templates";

// Gabarit « Votre accès à {nom} a été supprimé » (plan 04-19, UI-SPEC Surface 11) : copie fixée par l'UI-SPEC.

describe("renderMembershipRemovedEmail", () => {
  const mail = renderMembershipRemovedEmail({ orgName: "Agence Dupont" });

  it("correspond au snapshot", () => {
    expect(mail.subject).toMatchSnapshot();
    expect(mail.html).toMatchSnapshot();
    expect(mail.text).toMatchSnapshot();
  });

  it("a pour objet « Votre accès à {nom} a été supprimé »", () => {
    expect(mail.subject).toBe("Votre accès à Agence Dupont a été supprimé");
  });

  it("annonce la suppression par le propriétaire et que le compte reste actif", () => {
    const sentence =
      "L'organisation Agence Dupont a été supprimée par son propriétaire. Vous n'y avez plus accès. Votre compte Kessel reste actif.";
    expect(mail.text).toContain(sentence);
    expect(mail.html).toContain(sentence.replaceAll("'", "&#39;"));
  });

  it("ne porte ni bouton ni lien", () => {
    expect(mail.html).not.toContain("<a ");
    expect(mail.text).not.toMatch(/https?:\/\//);
  });

  it("garde l'objet sur une seule ligne et échappe le nom dans le HTML", () => {
    const hostile = renderMembershipRemovedEmail({ orgName: 'Agence\r\nBcc: x@evil.test <b>"' });

    expect(hostile.subject).not.toMatch(/[\r\n]/);
    expect(hostile.html).not.toContain("<b>");
    expect(hostile.html).toContain("&lt;b&gt;");
  });
});

describe("renderMembershipRemovedEmail en anglais", () => {
  const mail = renderMembershipRemovedEmail({ orgName: "Dupont Agency" }, "en");

  it("correspond au snapshot", () => {
    expect(mail.subject).toMatchSnapshot();
    expect(mail.html).toMatchSnapshot();
    expect(mail.text).toMatchSnapshot();
  });

  it("a un objet et un corps anglais, sans lien", () => {
    expect(mail.subject).toBe("Your access to Dupont Agency has been removed");
    expect(mail.text).toContain(
      "The organisation Dupont Agency has been deleted by its owner. You no longer have access to it. Your Kessel account stays active.",
    );
    expect(mail.html).toContain('<html lang="en">');
    expect(mail.html).not.toContain("<a ");
    expect(mail.text).not.toMatch(/https?:\/\//);
  });

  it("garde l'objet sur une seule ligne et échappe le nom dans le HTML", () => {
    const hostile = renderMembershipRemovedEmail({ orgName: 'Agency\r\nBcc: x@evil.test <b>"' }, "en");

    expect(hostile.subject).not.toMatch(/[\r\n]/);
    expect(hostile.html).not.toContain("<b>");
    expect(hostile.html).toContain("&lt;b&gt;");
  });

  it("sans locale, le rendu est identique au rendu français explicite", () => {
    expect(renderMembershipRemovedEmail({ orgName: "Agence Dupont" })).toEqual(
      renderMembershipRemovedEmail({ orgName: "Agence Dupont" }, "fr"),
    );
  });
});
