import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { InvoiceTransmissionDetailDto, InvoiceTransmissionEventDto } from "@kessel/shared";
import type { InvoiceActionFlags } from "@/entities/invoice/model";
import { TransmissionCardView, type TransmissionCardViewProps } from "./transmission-card";

// Rendu statique (environnement node) de la carte de transmission : chaque panneau a son texte exact
// (06-UI-SPEC S4a, S4b, S4c). La langue est forcée en fr par test-setup.ts.

// renderToStaticMarkup échappe l'apostrophe en entité HTML.
const esc = (text: string) => text.replaceAll("'", "&#x27;");
const noop = () => undefined;

const SHA = "a".repeat(64);

type InvoiceProps = TransmissionCardViewProps["invoice"];

const transmission = (overrides: Partial<InvoiceTransmissionDetailDto> = {}): InvoiceTransmissionDetailDto => ({
  id: "tr-1",
  invoiceId: "inv-1",
  status: "PENDING",
  lifecycleCode: null,
  reasonCode: null,
  connectionBlocked: false,
  frozenSha256: null,
  paReason: null,
  lastEventAt: null,
  canRetry: false,
  collection: null,
  events: [],
  ...overrides,
});

const invoice = (overrides: Partial<InvoiceProps> = {}): InvoiceProps => ({
  id: "inv-1",
  docType: "INVOICE",
  facturxStatus: "DONE",
  creditNoteId: null,
  creditNoteNumber: null,
  commitmentNumber: null,
  buyerSnapshot: null,
  ...overrides,
});

const flags = (overrides: Partial<InvoiceActionFlags> = {}): Pick<
  InvoiceActionFlags,
  "showCreditNote" | "creditNoteEnabled" | "creditNoteDisabledReason"
> => ({
  showCreditNote: true,
  creditNoteEnabled: true,
  creditNoteDisabledReason: null,
  ...overrides,
});

function render(tr: InvoiceTransmissionDetailDto, overrides: Partial<TransmissionCardViewProps> = {}): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <TransmissionCardView
        transmission={tr}
        invoice={invoice()}
        flags={flags()}
        isOwner
        onCorrect={noop}
        onRetry={noop}
        retryPending={false}
        onResendCollection={noop}
        resendCollectionPending={false}
        {...overrides}
      />
    </MemoryRouter>,
  );
}

const rejected = (overrides: Partial<InvoiceTransmissionDetailDto> = {}) =>
  transmission({ status: "REJECTED", paReason: "Adresse inconnue", frozenSha256: SHA, ...overrides });

describe("TransmissionCardView : rejet et refus corrigés par avoir (EINV-05, D-11)", () => {
  it("REJECTED owner sans avoir : panneau alert, motif et bouton de correction actif", () => {
    const html = render(rejected());

    expect(html).toContain('role="alert"');
    expect(html).toContain("Rejetée par la plateforme");
    expect(html).toContain(esc("Cette facture ne peut pas être modifiée ni renvoyée sous le même numéro."));
    expect(html).toContain("Motif indiqué");
    expect(html).toContain("Adresse inconnue");
    expect(html).toContain("Corriger par un avoir");
    expect(html).not.toContain('disabled=""');
  });

  it("le motif de la PA est rendu en texte brut : une balise est échappée", () => {
    const html = render(rejected({ paReason: "<b>gras</b>" }));

    expect(html).toContain("&lt;b&gt;gras&lt;/b&gt;");
    expect(html).not.toContain("<b>gras</b>");
  });

  it("REFUSED : titre, corps et motif absent", () => {
    const html = render(transmission({ status: "REFUSED", paReason: null }));

    expect(html).toContain("Refusée par votre client");
    expect(html).toContain("Votre client a refusé cette facture.");
    expect(html).toContain(esc("Aucun motif n'a été communiqué."));
  });

  it("avoir existant : lien Voir l'avoir à la place du bouton", () => {
    const html = render(rejected(), { invoice: invoice({ creditNoteId: "cn-1", creditNoteNumber: "AV-2026-0001" }) });

    expect(html).toContain(esc("Voir l'avoir AV-2026-0001"));
    expect(html).toContain('href="/invoices/cn-1"');
    expect(html).not.toContain("Corriger par un avoir");
  });

  it("non owner : bouton désactivé, raison existante en Tooltip et en sr-only", () => {
    const html = render(rejected(), {
      isOwner: false,
      flags: flags({ creditNoteEnabled: false, creditNoteDisabledReason: "role" }),
    });

    expect(html).toContain("Corriger par un avoir");
    expect(html).toContain('disabled=""');
    expect(html).toContain("sr-only");
    expect(html).toContain(esc("Réservé au propriétaire de l'organisation."));
  });

  it("acompte cité : bouton désactivé avec la raison existante", () => {
    const html = render(rejected(), { flags: flags({ creditNoteEnabled: false, creditNoteDisabledReason: "cited" }) });

    expect(html).toContain("Corriger par un avoir");
    expect(html).toContain(esc("Cet acompte est déduit sur une facture : créez d'abord un avoir sur celle-ci."));
  });

  it("document rejeté qui est un avoir : corps dédié, aucune action", () => {
    const html = render(rejected(), { invoice: invoice({ docType: "CREDIT_NOTE" }) });

    expect(html).toContain(esc("Cet avoir ne peut pas être modifié."));
    expect(html).not.toContain("Corriger par un avoir");
    expect(html).not.toContain("<button");
  });

  it("jamais de Modifier ni de Réémettre, quel que soit l'état", () => {
    const states: InvoiceTransmissionDetailDto[] = [
      rejected(),
      transmission({ status: "REFUSED" }),
      transmission({ status: "FAILED", reasonCode: "PRECHECK", canRetry: true }),
      transmission({ status: "FAILED", reasonCode: "RETRIES_EXHAUSTED", canRetry: true }),
      transmission({ status: "DEPOSITED", lifecycleCode: "200" }),
      transmission({ status: "PENDING", connectionBlocked: true }),
    ];
    for (const state of states) {
      const html = render(state);
      expect(html).not.toContain("Modifier");
      expect(html).not.toContain("Réémettre");
    }
  });
});

describe("TransmissionCardView : échecs et renvoi (A-21)", () => {
  it("FAILED PRECHECK owner canRetry : corps et Renvoyer, jamais Rejetée", () => {
    const html = render(transmission({ status: "FAILED", reasonCode: "PRECHECK", canRetry: true }));

    expect(html).toContain("Non transmise");
    expect(html).not.toContain("Rejetée");
    expect(html).toContain("Cette facture n&#x27;a pas été rejetée.");
    expect(html).toContain("Renvoyer");
  });

  it("FAILED RETRIES_EXHAUSTED : corps en rouge et Renvoyer", () => {
    const html = render(transmission({ status: "FAILED", reasonCode: "RETRIES_EXHAUSTED", canRetry: true }));

    expect(html).toContain("Échec de l&#x27;envoi");
    expect(html).toContain("Le fichier n&#x27;a pas changé.");
    expect(html).toContain("Renvoyer");
  });

  it("FAILED FILE_NOT_READY avec Factur-X FAILED : Renvoyer désactivé et raison", () => {
    const html = render(transmission({ status: "FAILED", reasonCode: "FILE_NOT_READY", canRetry: true }), {
      invoice: invoice({ facturxStatus: "FAILED" }),
    });

    expect(html).toContain("Fichier non prêt");
    expect(html).toContain("Renvoyer");
    expect(html).toContain('disabled=""');
    expect(html).toContain("Le Factur-X doit être prêt avant le renvoi.");
  });

  it("FAILED FILE_NOT_READY avec Factur-X DONE : Renvoyer actif", () => {
    const html = render(transmission({ status: "FAILED", reasonCode: "FILE_NOT_READY", canRetry: true }));

    expect(html).toContain("Renvoyer");
    expect(html).not.toContain('disabled=""');
  });

  it("non owner : pas de Renvoyer", () => {
    const html = render(transmission({ status: "FAILED", reasonCode: "PRECHECK", canRetry: true }), { isOwner: false });

    expect(html).toContain("Non transmise");
    expect(html).not.toContain("Renvoyer");
  });

  it("canRetry faux : pas de Renvoyer", () => {
    const html = render(transmission({ status: "FAILED", reasonCode: "RETRIES_EXHAUSTED", canRetry: false }));

    expect(html).not.toContain("Renvoyer");
  });

  it("FILE_ALTERED : Fichier altéré, corps dédié qui renvoie vers l'avoir, aucun Renvoyer", () => {
    const html = render(transmission({ status: "FAILED", reasonCode: "FILE_ALTERED", canRetry: false }));

    expect(html).toContain("Fichier altéré");
    expect(html).toContain("ne correspond plus à son empreinte");
    expect(html).toContain("corrigez-la avec un avoir");
    expect(html).not.toContain("Renvoyer");
  });

  it("CONNECTION_REPLACED : Suivi arrêté, corps dédié, aucun Renvoyer ni correction par avoir", () => {
    const html = render(transmission({ status: "FAILED", reasonCode: "CONNECTION_REPLACED", canRetry: false }));

    expect(html).toContain("Suivi arrêté");
    expect(html).toContain("Ce document a été envoyé avec la connexion précédente à la plateforme.");
    expect(html).not.toContain("Renvoyer");
    expect(html).not.toContain("Corriger par un avoir");
  });
});

describe("TransmissionCardView : envoi bloqué, hors périmètre, cycle de vie", () => {
  it("PENDING connexion bloquée, owner : corps et lien vers les réglages", () => {
    const html = render(transmission({ status: "PENDING", connectionBlocked: true }));

    expect(html).toContain("Envoi bloqué");
    expect(html).toContain("La connexion à votre plateforme doit être rétablie.");
    expect(html).toContain('href="/settings/einvoicing"');
    expect(html).toContain("Ouvrir les réglages");
  });

  it("PENDING connexion bloquée, membre : demande au propriétaire, sans lien", () => {
    const html = render(transmission({ status: "PENDING", connectionBlocked: true }), { isOwner: false });

    expect(html).toContain("Demandez au propriétaire de l&#x27;organisation de rétablir la connexion à la plateforme.");
    expect(html).not.toContain("/settings/einvoicing");
  });

  it("PENDING sain : En attente d'envoi et mise à jour automatique", () => {
    const html = render(transmission({ status: "PENDING" }));

    expect(html).toContain(esc("En attente d'envoi"));
    expect(html).toContain("Mise à jour automatique.");
  });

  it.each([
    ["PRIVATE_BUYER", "Le client est un particulier"],
    ["FOREIGN_BUYER", "Le client est établi hors de France"],
    ["PUBLIC_ENTITY", "Le client est une entité publique"],
    ["CORRECTS_REJECTED_OR_REFUSED", "Cet avoir annule une facture rejetée ou refusée"],
    ["CORRECTS_UNACCEPTED", "Cet avoir annule une facture que la plateforme"],
  ] as const)("NOT_APPLICABLE %s : sa pastille et sa phrase, ni panneau ni historique", (reasonCode, sentence) => {
    const html = render(transmission({ status: "NOT_APPLICABLE", reasonCode }));

    expect(html).toContain(reasonCode === "PUBLIC_ENTITY" ? "À déposer sur Chorus Pro" : "Non concernée");
    expect(html).toContain(sentence);
    expect(html).not.toContain("role=");
    expect(html).not.toContain("Historique");
  });

  it("NOT_APPLICABLE PUBLIC_ENTITY : badge ambre, message et lien Chorus Pro sécurisé (D-14)", () => {
    const html = render(transmission({ status: "NOT_APPLICABLE", reasonCode: "PUBLIC_ENTITY" }));

    expect(html).toContain("À déposer sur Chorus Pro");
    expect(html).toContain("bg-amber-100");
    expect(html).toContain("Kessel ne transmet pas cette facture. Déposez-la vous-même sur Chorus Pro.");
    expect(html).toContain('href="https://portail.chorus-pro.gouv.fr"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("Ouvrir Chorus Pro");
  });

  it("PUBLIC_ENTITY avec n° d'engagement et sans code service : valeur en mono, « Non renseigné » en gris (D-15)", () => {
    const html = render(transmission({ status: "NOT_APPLICABLE", reasonCode: "PUBLIC_ENTITY" }), {
      invoice: invoice({ commitmentNumber: "EJ-1", buyerSnapshot: { isPublicEntity: true } }),
    });

    expect(html).toContain("Code service");
    expect(html).toContain("Numéro d&#x27;engagement");
    expect(html).toMatch(/<span[^>]*min-w-0[^>]*font-mono[^>]*>EJ-1<\/span>/);
    expect(html).toMatch(/<span[^>]*text-slate-400[^>]*>Non renseigné<\/span>/);
    expect(html.match(/Non renseigné/g)).toHaveLength(1);
  });

  it("PUBLIC_ENTITY avec les deux références : les deux valeurs figées s'affichent", () => {
    const html = render(transmission({ status: "NOT_APPLICABLE", reasonCode: "PUBLIC_ENTITY" }), {
      invoice: invoice({ commitmentNumber: "EJ-1", buyerSnapshot: { isPublicEntity: true, serviceCode: "SERV-7" } }),
    });

    expect(html).toContain(">EJ-1<");
    expect(html).toContain(">SERV-7<");
    expect(html).not.toContain("Non renseigné");
  });

  it("PUBLIC_ENTITY sans aucune référence : la paire reste visible, deux « Non renseigné »", () => {
    const html = render(transmission({ status: "NOT_APPLICABLE", reasonCode: "PUBLIC_ENTITY" }));

    expect(html.match(/Non renseigné/g)).toHaveLength(2);
  });

  it("acheteur privé : aucune paire Chorus Pro", () => {
    const html = render(transmission({ status: "NOT_APPLICABLE", reasonCode: "PRIVATE_BUYER" }), {
      invoice: invoice({ commitmentNumber: "EJ-1", buyerSnapshot: { serviceCode: "SERV-7" } }),
    });

    expect(html).not.toContain("Code service");
    expect(html).not.toContain("EJ-1");
    expect(html).not.toContain("SERV-7");
  });

  it("NOT_APPLICABLE autre raison : badge neutre, aucun lien Chorus Pro", () => {
    const html = render(transmission({ status: "NOT_APPLICABLE", reasonCode: "FOREIGN_BUYER" }));

    expect(html).toContain("Non concernée");
    expect(html).not.toContain("chorus-pro");
    expect(html).not.toContain("Ouvrir Chorus Pro");
  });

  it("DEPOSITED 212 : Encaissée et note de cycle de vie", () => {
    const html = render(transmission({ status: "DEPOSITED", lifecycleCode: "212", lastEventAt: "2026-11-26T09:30:00.000Z" }));

    expect(html).toContain("Encaissée");
    expect(html).toContain("Encaissement notifié à la plateforme.");
    expect(html).toContain("distinct du statut Payée de Kessel");
    expect(html).toContain("Dernier événement le 26/11/2026");
  });

  it.each(["SUBMITTED", "DEPOSITED", "REJECTED"] as const)(
    "fichier figé : la ligne d'empreinte est rendue pour %s",
    (status) => {
      const html = render(transmission({ status, lifecycleCode: status === "DEPOSITED" ? "200" : null, frozenSha256: SHA }));

      expect(html).toContain("Fichier figé à l&#x27;envoi. Empreinte SHA-256 :");
      expect(html).toContain(SHA);
    },
  );

  it("fichier non figé : aucune ligne d'empreinte", () => {
    expect(render(transmission({ status: "PENDING" }))).not.toContain("Empreinte SHA-256");
    expect(
      render(transmission({ status: "FAILED", reasonCode: "FILE_NOT_READY", canRetry: true, frozenSha256: null })),
    ).not.toContain("Empreinte SHA-256");
  });
});

const event = (n: number, overrides: Partial<InvoiceTransmissionEventDto> = {}): InvoiceTransmissionEventDto => ({
  id: `ev-${n}`,
  kind: "SENT",
  lifecycleCode: null,
  reason: null,
  occurredAt: `2026-11-2${n}T09:30:00.000Z`,
  ...overrides,
});

const withEvents = (count: number, overrides: Partial<InvoiceTransmissionEventDto> = {}) =>
  transmission({
    status: "DEPOSITED",
    lifecycleCode: "200",
    events: Array.from({ length: count }, (_, i) => event(count - i, overrides)),
  });

describe("TransmissionCardView : notification d'encaissement (S4, D-05)", () => {
  const deposited = (collection: InvoiceTransmissionDetailDto["collection"], events: InvoiceTransmissionEventDto[] = []) =>
    transmission({
      status: "DEPOSITED",
      lifecycleCode: "200",
      lastEventAt: "2026-11-26T09:30:00.000Z",
      collection,
      events,
    });

  it("SENT : ligne grise entre le dernier événement et l'historique, badge inchangé", () => {
    const html = render(
      deposited({ state: "SENT", nextAttemptAt: null, canResend: false }, [
        event(1, { kind: "COLLECTION_SENT" }),
      ]),
    );

    const line = html.indexOf("Notification envoyée. Le statut Encaissée apparaîtra");
    expect(line).toBeGreaterThan(html.indexOf("Dernier événement le"));
    expect(line).toBeLessThan(html.indexOf("Historique"));
    expect(html).toContain("Notification d&#x27;encaissement envoyée à la plateforme");
    expect(html).toContain("Déposée");
    expect(html).not.toContain("role=");
  });

  it.each([
    ["WAITING_DEPOSIT", "dès que la plateforme aura pris en charge la facture"],
    ["QUEUED", "en attente d&#x27;envoi à la plateforme"],
  ] as const)("%s : ligne grise sans role", (state, sentence) => {
    const html = render(deposited({ state, nextAttemptAt: null, canResend: false }));

    expect(html).toContain(sentence);
    expect(html).not.toContain("role=");
  });

  it("RETRYING : panneau ambre role status avec la date du prochain essai", () => {
    const html = render(deposited({ state: "RETRYING", nextAttemptAt: "2026-11-27T10:00:00.000Z", canResend: false }));

    expect(html).toContain('role="status"');
    expect(html).toContain("Nouvel essai automatique prévu le 27/11/2026");
    expect(html).not.toContain("{{date}}");
  });

  it("FAILED : panneau rouge role alert au premier rendu", () => {
    const html = render(deposited({ state: "FAILED", nextAttemptAt: null, canResend: false }));

    expect(html).toContain('role="alert"');
    expect(html).toContain("La facture reste payée dans Kessel.");
  });

  describe("renvoi de la notification (A-10)", () => {
    const failed = (canResend: boolean) => deposited({ state: "FAILED", nextAttemptAt: null, canResend });

    it("owner et canResend : bouton outline Renvoyer la notification, actif", () => {
      const html = render(failed(true));

      expect(html).toContain("Renvoyer la notification");
      expect(html).toContain("<button");
      expect(html).not.toContain('disabled=""');
      expect(html).toContain('aria-busy="false"');
      expect(html).not.toContain("animate-spin");
    });

    it("renvoi en cours : bouton désactivé, aria-busy et indicateur animé (UI-REVIEW 07)", () => {
      const html = render(failed(true), { resendCollectionPending: true });

      expect(html).toContain('disabled=""');
      expect(html).toContain('aria-busy="true"');
      expect(html).toContain("animate-spin");
      expect(html).toContain("motion-reduce:animate-none");
    });

    it("membre : pas de bouton", () => {
      expect(render(failed(true), { isOwner: false })).not.toContain("Renvoyer la notification");
    });

    it("canResend faux : pas de bouton", () => {
      expect(render(failed(false))).not.toContain("Renvoyer la notification");
    });

    it("en cours : bouton désactivé avec aria-busy", () => {
      const html = render(failed(true), { resendCollectionPending: true });

      expect(html).toContain('disabled=""');
      expect(html).toContain('aria-busy="true"');
    });

    it("hors FAILED : jamais de bouton, même si le serveur répond canResend", () => {
      const html = render(deposited({ state: "RETRYING", nextAttemptAt: "2026-11-27T10:00:00.000Z", canResend: true }));

      expect(html).not.toContain("Renvoyer la notification");
    });
  });

  it("CONFIRMED : aucun bloc, badge Encaissée et note mise à jour", () => {
    const html = render(
      transmission({
        status: "DEPOSITED",
        lifecycleCode: "212",
        collection: { state: "CONFIRMED", nextAttemptAt: null, canResend: false },
      }),
    );

    expect(html).toContain("Encaissée");
    expect(html).toContain("Encaissement notifié à la plateforme.");
    expect(html).not.toContain("Notification d&#x27;encaissement");
    expect(html).not.toContain("role=");
  });

  it("collection absente : aucun bloc", () => {
    expect(render(deposited(null))).not.toContain("encaissement");
  });
});

describe("TransmissionCardView : historique (S4c)", () => {
  it("7 événements : liste ordonnée de 5 éléments et bouton de dépliage replié", () => {
    const html = render(withEvents(7));

    expect(html).toContain("Historique");
    expect(html).toContain("<ol");
    expect(html.match(/<li/g)).toHaveLength(5);
    expect(html).toContain("Afficher les 2 événements précédents");
    expect(html).toContain('aria-expanded="false"');
  });

  it("6 événements : le bouton est au singulier", () => {
    const html = render(withEvents(6));

    expect(html.match(/<li/g)).toHaveLength(5);
    expect(html).toContain(esc("Afficher l'événement précédent"));
  });

  it("5 événements : pas de bouton de dépliage", () => {
    const html = render(withEvents(5));

    expect(html.match(/<li/g)).toHaveLength(5);
    expect(html).not.toContain("aria-expanded");
  });

  it("chaque élément porte un time avec dateTime ISO", () => {
    const html = render(withEvents(3));

    expect(html.match(/<time dateTime="2026-11-2\dT09:30:00.000Z"/g)).toHaveLength(3);
  });

  it("événement propre à Kessel : libellé seul, le champ reason n'est jamais affiché", () => {
    const html = render(
      transmission({
        status: "FAILED",
        reasonCode: "CONNECTION_REPLACED",
        events: [event(1, { kind: "FAILED", reason: "CONNECTION_REPLACED" })],
      }),
    );

    expect(html).toContain("Connexion remplacée");
    expect(html.match(/CONNECTION_REPLACED/g)).toBeNull();
  });

  it("événement de la PA : libellé du code et motif en texte brut échappé", () => {
    const html = render(
      transmission({
        status: "REJECTED",
        events: [event(1, { kind: "PA_REJECTED", reason: "<i>Adresse inconnue</i>" })],
      }),
    );

    expect(html).toContain("Rejetée");
    expect(html).toContain("&lt;i&gt;Adresse inconnue&lt;/i&gt;");
    expect(html).not.toContain("<i>");
  });

  it("événement PA_OTHER : libellé générique, aucun code dans le HTML", () => {
    const html = render(
      transmission({ status: "DEPOSITED", lifecycleCode: "200", events: [event(1, { kind: "PA_OTHER" })] }),
    );

    expect(html).toContain("Autre événement de la plateforme");
    expect(html).not.toContain("fr:");
    expect(html).not.toContain("ppf:");
  });

  it("NOT_APPLICABLE : aucun historique même avec des événements", () => {
    const html = render(transmission({ status: "NOT_APPLICABLE", reasonCode: "PRIVATE_BUYER", events: [event(1)] }));

    expect(html).not.toContain("Historique");
    expect(html).not.toContain("<ol");
  });

  it("annonce : aucun texte sr-only de changement au premier rendu", () => {
    expect(render(transmission({ status: "PENDING" }))).not.toContain("Statut de transmission :");
  });
});
