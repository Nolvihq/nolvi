// Dictionnaire FR/EN des emails transactionnels (UI-SPEC « Emails transactionnels »).
import type { LegalField, MissingLegalField } from "@kessel/shared";
import type { MailLocale } from "./mail-helpers";

export interface InvoiceBodyArgs {
  agency: string;
  number: string;
  amount: string;
  dueDate: string | null;
}

export interface DepositInvoiceBodyArgs {
  agency: string;
  number: string;
  amount: string;
  collectedAt: string;
}

export interface AccountLinkMessages {
  subject: string;
  body: string;
  cta: string;
  ignore: string;
}

export interface MailMessages {
  greeting: string;
  testSubject: string;
  invoiceSubject: (number: string, agency: string) => string;
  depositInvoiceSubject: (number: string, agency: string) => string;
  reminderSubject: (number: string) => string;
  portalSubject: (agency: string) => string;
  invoiceBody: (args: InvoiceBodyArgs) => string;
  depositInvoiceBody: (args: DepositInvoiceBodyArgs) => string;
  reminderBody: (args: InvoiceBodyArgs) => string;
  portalBody: string;
  testBody: string;
  payCta: string;
  portalCta: string;
  linkValidUntil: (date: string) => string;
  attachment: string;
  linkFallback: (url: string) => string;
  footer: (agency: string) => string;
  depositAlertSubject: string;
  depositAlertBody: string;
  depositAlertFieldsIntro: string;
  depositAlertCta: string;
  depositRateFallbackSubject: string;
  depositRateFallbackBody: (rate: string) => string;
  depositRateFallbackCheck: string;
  depositRateFallbackAlso: (rate: string) => string;
  legalFieldLabel: (item: MissingLegalField) => string;
  verify: AccountLinkMessages;
  reset: AccountLinkMessages;
  orgExportReady: {
    subject: string;
    body: (expiresOn: string) => string;
    cta: string;
    footer: string;
  };
  invoicesMonthly: {
    subject: (periodLabel: string) => string;
    attachmentBody: (periodLabel: string) => string;
    linkBody: (periodLabel: string, expiresOn: string) => string;
    legalReminder: string;
    cta: string;
    footer: string;
  };
  membershipRemoved: {
    subject: (orgName: string) => string;
    body: (orgName: string) => string;
    footer: string;
  };
}

// Libellés des champs d'identité manquants, alignés sur LEGAL_FIELD_LABEL de l'interface web (status.ts).
// Le champ `siret` existe côté vendeur ET acheteur : le libellé dépend du scope.
type FieldLabels = Record<LegalField, string> & { buyerSiret: string };

function labelOf(labels: FieldLabels, item: MissingLegalField): string {
  return item.scope === "buyer" && item.field === "siret" ? labels.buyerSiret : labels[item.field];
}

const FR_FIELDS: FieldLabels = {
  siret: "SIRET de votre organisation (14 chiffres)",
  siren: "SIREN/SIRET du client (clients français)",
  buyerSiret: "SIRET du client (14 chiffres, entité publique)",
  operationCategory: "Catégorie d'opération de la facture",
  legalStreet: "Adresse légale : rue",
  legalPostalCode: "Adresse légale : code postal",
  legalCity: "Adresse légale : ville",
  legalCountry: "Adresse légale : pays",
  street: "Adresse du client : rue",
  postalCode: "Adresse du client : code postal",
  city: "Adresse du client : ville",
  country: "Adresse du client : pays",
  client: "Aucun client rattaché. Rattachez un client avant d'émettre.",
  vatNumber: "Numéro de TVA de votre organisation",
  routingAddress: "Adresse de routage (SIREN suivi d'au plus deux suffixes)",
  dueDate: "Date d'échéance de la facture",
  lines: "Au moins une ligne de facture",
};

const EN_FIELDS: FieldLabels = {
  siret: "Your organisation's SIRET (14 digits)",
  siren: "Client SIREN/SIRET (French clients)",
  buyerSiret: "Client SIRET (14 digits, public entity)",
  operationCategory: "Invoice operation category",
  legalStreet: "Legal address: street",
  legalPostalCode: "Legal address: postal code",
  legalCity: "Legal address: city",
  legalCountry: "Legal address: country",
  street: "Client address: street",
  postalCode: "Client address: postal code",
  city: "Client address: city",
  country: "Client address: country",
  client: "No client attached. Attach a client before issuing.",
  vatNumber: "VAT number of your organisation",
  routingAddress: "Routing address (SIREN followed by at most two suffixes)",
  dueDate: "Invoice due date",
  lines: "At least one invoice line",
};

const FR: MailMessages = {
  greeting: "Bonjour,",
  testSubject: "Email de test Kessel",
  invoiceSubject: (number, agency) => `Facture ${number} de ${agency}`,
  depositInvoiceSubject: (number, agency) => `Facture d'acompte ${number} de ${agency}`,
  reminderSubject: (number) => `Rappel : facture ${number} en attente de paiement`,
  portalSubject: (agency) => `Votre accès au portail de ${agency}`,
  invoiceBody: ({ agency, number, amount, dueDate }) =>
    `${agency} vous a envoyé la facture ${number} d'un montant de ${amount}` +
    (dueDate ? `, à régler avant le ${dueDate}.` : "."),
  depositInvoiceBody: ({ agency, number, amount, collectedAt }) =>
    `${agency} vous a envoyé la facture d'acompte ${number} de ${amount}, réglée le ${collectedAt}. Aucun paiement n'est attendu.`,
  reminderBody: ({ number, amount, dueDate }) =>
    dueDate
      ? `La facture ${number} d'un montant de ${amount} était à régler avant le ${dueDate}. Elle reste en attente de paiement.`
      : `La facture ${number} d'un montant de ${amount} reste en attente de paiement.`,
  portalBody:
    "Cliquez sur le bouton ci-dessous pour accéder à votre espace client. Ce lien est valable 24 heures et ne peut être utilisé qu'une fois.",
  testBody: "Si vous lisez ce message, la configuration SMTP de votre instance fonctionne.",
  payCta: "Payer la facture",
  portalCta: "Accéder au portail",
  linkValidUntil: (date) => `Ce lien de paiement est valable jusqu'au ${date}.`,
  attachment: "La facture est jointe à cet email (PDF).",
  linkFallback: (url) => `Si le bouton ne fonctionne pas, copiez ce lien : ${url}`,
  footer: (agency) => `Envoyé au nom de ${agency}. Répondez à cet email pour contacter ${agency}.`,
  depositAlertSubject: "Acompte encaissé : une facture attend vos informations",
  depositAlertBody:
    "Le paiement d'un acompte est bien enregistré. Sa facture reste en brouillon, sans numéro, car des informations légales manquent.",
  depositAlertFieldsIntro: "Complétez ces informations, puis émettez la facture :",
  depositAlertCta: "Ouvrir le brouillon",
  depositRateFallbackSubject: "Acompte encaissé : vérifiez le taux de TVA de sa facture",
  depositRateFallbackBody: (rate) =>
    `Le paiement d'un acompte est bien enregistré. Sa facture reste en brouillon, sans numéro, car le budget du projet n'a pas pu être lu : la TVA a été calculée au taux par défaut de votre organisation (${rate} %).`,
  depositRateFallbackCheck: "Vérifiez ce taux avant d'émettre la facture.",
  depositRateFallbackAlso: (rate) =>
    `La TVA a aussi été calculée au taux par défaut de votre organisation (${rate} %), car le budget du projet n'a pas pu être lu. Vérifiez ce taux avant d'émettre la facture.`,
  legalFieldLabel: (item) => labelOf(FR_FIELDS, item),
  verify: {
    subject: "Confirmez votre adresse email",
    body: "Bienvenue sur Kessel. Confirmez votre adresse pour activer votre compte.",
    cta: "Confirmer mon adresse",
    ignore: "Si vous n'êtes pas à l'origine de cette inscription, ignorez cet email.",
  },
  reset: {
    subject: "Réinitialisez votre mot de passe",
    body: "Vous avez demandé à choisir un nouveau mot de passe.",
    cta: "Choisir un nouveau mot de passe",
    ignore: "Si vous n'êtes pas à l'origine de cette demande, ignorez cet email : votre mot de passe ne change pas.",
  },
  orgExportReady: {
    subject: "Votre export de données est prêt",
    body: (expiresOn) =>
      `L'export de votre organisation est prêt. Connectez-vous pour le télécharger avant le ${expiresOn}.`,
    cta: "Télécharger l'export",
    footer: "Vous recevez cet email car vous avez demandé l'export des données de votre organisation.",
  },
  invoicesMonthly: {
    subject: (periodLabel) => `Vos factures de ${periodLabel}`,
    attachmentBody: (periodLabel) =>
      `Vous trouverez en pièce jointe les factures, avoirs et factures d'acompte émis en ${periodLabel} (PDF et Factur-X). Conservez cette archive : Kessel n'est pas votre archive légale.`,
    linkBody: (periodLabel, expiresOn) =>
      `L'archive de vos factures de ${periodLabel} est trop volumineuse pour être jointe. Connectez-vous pour la télécharger avant le ${expiresOn}.`,
    legalReminder: "Conservez cette archive : Kessel n'est pas votre archive légale.",
    cta: "Télécharger l'archive",
    footer: "Vous recevez cet email car l'export mensuel des factures est activé pour votre organisation.",
  },
  membershipRemoved: {
    subject: (orgName) => `Votre accès à ${orgName} a été supprimé`,
    body: (orgName) =>
      `L'organisation ${orgName} a été supprimée par son propriétaire. Vous n'y avez plus accès. Votre compte Kessel reste actif.`,
    footer: "Vous recevez cet email car vous étiez membre de cette organisation.",
  },
};

const EN: MailMessages = {
  greeting: "Hello,",
  testSubject: "Kessel test email",
  invoiceSubject: (number, agency) => `Invoice ${number} from ${agency}`,
  depositInvoiceSubject: (number, agency) => `Deposit invoice ${number} from ${agency}`,
  reminderSubject: (number) => `Reminder: invoice ${number} awaiting payment`,
  portalSubject: (agency) => `Your access to ${agency}'s portal`,
  invoiceBody: ({ agency, number, amount, dueDate }) =>
    `${agency} sent you invoice ${number} for ${amount}` + (dueDate ? `, due by ${dueDate}.` : "."),
  depositInvoiceBody: ({ agency, number, amount, collectedAt }) =>
    `${agency} sent you deposit invoice ${number} for ${amount}, paid on ${collectedAt}. No payment is due.`,
  reminderBody: ({ number, amount, dueDate }) =>
    dueDate
      ? `Invoice ${number} for ${amount} was due on ${dueDate} and is still awaiting payment.`
      : `Invoice ${number} for ${amount} is still awaiting payment.`,
  portalBody:
    "Use the button below to access your client area. This link is valid for 24 hours and can be used only once.",
  testBody: "If you can read this, your instance's SMTP configuration works.",
  payCta: "Pay invoice",
  portalCta: "Open the portal",
  linkValidUntil: (date) => `This payment link is valid until ${date}.`,
  attachment: "The invoice is attached to this email (PDF).",
  linkFallback: (url) => `If the button does not work, copy this link: ${url}`,
  footer: (agency) => `Sent on behalf of ${agency}. Reply to this email to contact ${agency}.`,
  depositAlertSubject: "Deposit received: an invoice is waiting for your details",
  depositAlertBody:
    "A deposit payment has been recorded. Its invoice stays a draft, without a number, because legal details are missing.",
  depositAlertFieldsIntro: "Complete these details, then issue the invoice:",
  depositAlertCta: "Open the draft",
  depositRateFallbackSubject: "Deposit received: check the VAT rate of its invoice",
  depositRateFallbackBody: (rate) =>
    `A deposit payment has been recorded. Its invoice stays a draft, without a number, because the project budget could not be read: VAT was calculated at your organisation's default rate (${rate}%).`,
  depositRateFallbackCheck: "Check this rate before issuing the invoice.",
  depositRateFallbackAlso: (rate) =>
    `VAT was also calculated at your organisation's default rate (${rate}%), because the project budget could not be read. Check this rate before issuing the invoice.`,
  legalFieldLabel: (item) => labelOf(EN_FIELDS, item),
  verify: {
    subject: "Confirm your email address",
    body: "Welcome to Kessel. Confirm your address to activate your account.",
    cta: "Confirm my address",
    ignore: "If you did not create this account, ignore this email.",
  },
  reset: {
    subject: "Reset your password",
    body: "You asked to choose a new password.",
    cta: "Choose a new password",
    ignore: "If you did not make this request, ignore this email: your password does not change.",
  },
  orgExportReady: {
    subject: "Your data export is ready",
    body: (expiresOn) =>
      `Your organisation's export is ready. Sign in to download it before ${expiresOn}.`,
    cta: "Download the export",
    footer: "You are receiving this email because you requested an export of your organisation's data.",
  },
  invoicesMonthly: {
    subject: (periodLabel) => `Your invoices for ${periodLabel}`,
    attachmentBody: (periodLabel) =>
      `Attached are the invoices, credit notes and deposit invoices issued in ${periodLabel} (PDF and Factur-X). Keep this archive: Kessel is not your legal archive.`,
    linkBody: (periodLabel, expiresOn) =>
      `The archive of your invoices for ${periodLabel} is too large to attach. Sign in to download it before ${expiresOn}.`,
    legalReminder: "Keep this archive: Kessel is not your legal archive.",
    cta: "Download the archive",
    footer: "You are receiving this email because the monthly invoice export is enabled for your organisation.",
  },
  membershipRemoved: {
    subject: (orgName) => `Your access to ${orgName} has been removed`,
    body: (orgName) =>
      `The organisation ${orgName} has been deleted by its owner. You no longer have access to it. Your Kessel account stays active.`,
    footer: "You are receiving this email because you were a member of this organisation.",
  },
};

export const MESSAGES: Record<MailLocale, MailMessages> = { fr: FR, en: EN };
