// Gabarit d'email « Votre accès à {nom} a été supprimé » (plan 04-19, UI-SPEC Surface 11, D-18) : envoyé aux
// membres d'une organisation supprimée par son owner. Français seulement, habillage « Kessel » (l'org n'existe plus).
// Aucun lien, aucun I/O, aucun log : le nom de l'org est une donnée de l'agence.
import { renderLayout, renderTextLayout, type LayoutOptions, type MailBranding } from "./layout";
import { MESSAGES } from "./messages";
import type { RenderedMail } from "./templates";

const KESSEL_BRANDING: MailBranding = { orgName: "Kessel", logo: null, brandColor: null };

const COPY = {
  subject: (orgName: string) => `Votre accès à ${orgName} a été supprimé`,
  body: (orgName: string) =>
    `L'organisation ${orgName} a été supprimée par son propriétaire. Vous n'y avez plus accès. Votre compte Kessel reste actif.`,
  footer: "Vous recevez cet email car vous étiez membre de cette organisation.",
} as const;

/** Une seule ligne : défense en profondeur contre l'injection d'en-tête par un nom d'org contenant CR/LF. */
function singleLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function renderMembershipRemovedEmail(data: { orgName: string }): RenderedMail {
  const orgName = singleLine(data.orgName);
  const layout: LayoutOptions = {
    locale: "fr",
    branding: KESSEL_BRANDING,
    paragraphs: [MESSAGES.fr.greeting, COPY.body(orgName)],
    footer: COPY.footer,
  };
  return { subject: COPY.subject(orgName), html: renderLayout(layout), text: renderTextLayout(layout) };
}
