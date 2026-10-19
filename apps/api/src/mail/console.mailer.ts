import { Logger } from "@nestjs/common";
import type { MailerPort, MailMessage } from "./mailer.port";

/** Mode sans SMTP (D-07) : ne journalise que le type d'email et l'id de ressource. */
export class ConsoleMailer implements MailerPort {
  readonly configured = false;
  private readonly logger = new Logger("ConsoleMailer");

  async send(m: MailMessage): Promise<void> {
    this.logger.log(
      `Email non envoyé (SMTP non configuré) : type=${m.meta.kind} ressource=${m.meta.resourceId ?? "-"}`,
    );
  }
}
