import { Logger } from "@nestjs/common";
import type { Transporter } from "nodemailer";
import { MailerError, type MailerPort, type MailMessage } from "./mailer.port";
import { sanitizeDisplayName } from "./templates/mail-helpers";

const SAFE_ERROR_CODE = /^[A-Z0-9_]{1,32}$/;

function extractSafeCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && SAFE_ERROR_CODE.test(code) ? code : undefined;
}

/** Adaptateur SMTP (nodemailer). D-08 : From = MAIL_FROM, jamais l'adresse de l'agence. */
export class SmtpMailer implements MailerPort {
  readonly configured = true;
  private readonly logger = new Logger("SmtpMailer");

  constructor(
    private readonly transport: Pick<Transporter, "sendMail">,
    private readonly fromAddress: string,
  ) {}

  async send(m: MailMessage): Promise<void> {
    try {
      await this.transport.sendMail({
        from: { name: sanitizeDisplayName(m.fromName) ?? this.fromAddress, address: this.fromAddress },
        to: m.to,
        ...(m.replyTo ? { replyTo: m.replyTo } : {}),
        subject: m.subject,
        text: m.text,
        html: m.html,
        attachments: m.attachments,
      });
    } catch (error: unknown) {
      const code = extractSafeCode(error);
      // D-07 : ni destinataire, ni lien, ni message d'erreur brut.
      this.logger.error(
        `Échec d'envoi SMTP : type=${m.meta.kind} ressource=${m.meta.resourceId ?? "-"} code=${code ?? "-"}`,
      );
      throw new MailerError(code);
    }
  }
}
