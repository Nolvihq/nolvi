// Dictionnaire FR/EN des emails transactionnels (UI-SPEC « Emails transactionnels »).
import type { MailLocale } from "./mail-helpers";

export interface InvoiceBodyArgs {
  agency: string;
  number: string;
  amount: string;
  dueDate: string | null;
}

export interface MailMessages {
  greeting: string;
  testSubject: string;
  invoiceSubject: (number: string, agency: string) => string;
  reminderSubject: (number: string) => string;
  portalSubject: (agency: string) => string;
  invoiceBody: (args: InvoiceBodyArgs) => string;
  reminderBody: (args: InvoiceBodyArgs) => string;
  portalBody: string;
  testBody: string;
  payCta: string;
  portalCta: string;
  linkValidUntil: (date: string) => string;
  attachment: string;
  linkFallback: (url: string) => string;
  footer: (agency: string) => string;
}

const FR: MailMessages = {
  greeting: "Bonjour,",
  testSubject: "Email de test Kessel",
  invoiceSubject: (number, agency) => `Facture ${number} de ${agency}`,
  reminderSubject: (number) => `Rappel : facture ${number} en attente de paiement`,
  portalSubject: (agency) => `Votre accès au portail de ${agency}`,
  invoiceBody: ({ agency, number, amount, dueDate }) =>
    `${agency} vous a envoyé la facture ${number} d'un montant de ${amount}` +
    (dueDate ? `, à régler avant le ${dueDate}.` : "."),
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
};

const EN: MailMessages = {
  greeting: "Hello,",
  testSubject: "Kessel test email",
  invoiceSubject: (number, agency) => `Invoice ${number} from ${agency}`,
  reminderSubject: (number) => `Reminder: invoice ${number} awaiting payment`,
  portalSubject: (agency) => `Your access to ${agency}'s portal`,
  invoiceBody: ({ agency, number, amount, dueDate }) =>
    `${agency} sent you invoice ${number} for ${amount}` + (dueDate ? `, due by ${dueDate}.` : "."),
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
};

export const MESSAGES: Record<MailLocale, MailMessages> = { fr: FR, en: EN };
