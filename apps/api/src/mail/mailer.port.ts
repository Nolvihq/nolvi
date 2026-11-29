// Port d'envoi d'email (PROD-06). Contrat pur : aucune dépendance SMTP/Nest.
// D-07 : aucun contenu sensible (destinataire, corps, lien) dans les erreurs ni les logs.
// D-08 : jamais d'adresse d'agence en From ; seuls `fromName` (assaini) et `replyTo` sont portés.

/** Jeton DI du mailer (@Inject(MAILER)) — les adaptateurs SMTP/console se branchent derrière. */
export const MAILER = Symbol("MAILER");

export type MailKind =
  | "test"
  | "invoice"
  | "reminder"
  | "portal-access"
  | "deposit-draft-alert"
  | "verify-email"
  | "reset-password"
  | "org-export-ready"
  | "invoices-monthly"
  | "membership-removed";

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  fromName?: string;
  replyTo?: string;
  attachments?: MailAttachment[];
  meta: { kind: MailKind; resourceId?: string };
}

export interface MailerPort {
  /** false si aucun transport n'est configuré (SMTP_* absent) : l'UI désactive alors les envois. */
  readonly configured: boolean;
  send(message: MailMessage): Promise<void>;
}

export const MAILER_ERROR_MESSAGE = "Échec de l'envoi de l'email.";

/** Erreur d'envoi : message FR fixe, `code` = code SMTP/nodemailer assaini (jamais de contenu du mail). */
export class MailerError extends Error {
  readonly code?: string;

  constructor(code?: string) {
    super(MAILER_ERROR_MESSAGE);
    this.name = "MailerError";
    this.code = code;
  }
}
