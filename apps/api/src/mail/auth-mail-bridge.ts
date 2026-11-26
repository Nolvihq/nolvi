import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { describeError, setAuthMailer } from "@kessel/auth";
import { MAILER, type MailerPort, type MailKind } from "./mailer.port";
import { renderResetPasswordEmail, renderVerifyEmail } from "./templates/account-templates";
import type { RenderedMail } from "./templates/templates";

/**
 * Branche les emails de Better Auth (vérification, réinitialisation) sur le MAILER injecté.
 * Un échec d'envoi ne journalise que le type d'email et le nom/code de l'erreur : son message peut contenir
 * le destinataire (D-07).
 */
@Injectable()
export class AuthMailBridge implements OnModuleInit {
  private readonly logger = new Logger("AuthMailBridge");

  constructor(@Inject(MAILER) private readonly mailer: MailerPort) {}

  onModuleInit(): void {
    setAuthMailer({
      // La langue est celle de la requête d'origine (cookie ou Accept-Language, I18N-01) : français par défaut.
      sendVerification: ({ to, url, locale }) =>
        this.deliver("verify-email", to, renderVerifyEmail({ url }, locale ?? "fr")),
      sendReset: ({ to, url, locale }) =>
        this.deliver("reset-password", to, renderResetPasswordEmail({ url }, locale ?? "fr")),
    });
  }

  private async deliver(kind: MailKind, to: string, mail: RenderedMail): Promise<void> {
    try {
      await this.mailer.send({ to, subject: mail.subject, html: mail.html, text: mail.text, meta: { kind } });
    } catch (err) {
      const { name, code } = describeError(err);
      this.logger.warn(`Email non envoyé : type=${kind} erreur=${name}${code ? ` code=${code}` : ""}`);
    }
  }
}
