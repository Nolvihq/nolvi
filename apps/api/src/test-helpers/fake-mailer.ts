import { MailerError, type MailerPort, type MailMessage } from "../mail/mailer.port";

/** Faux mailer de test : accumule les messages, peut échouer une fois. */
export class FakeMailer implements MailerPort {
  configured = true;
  failNext = false;
  readonly sent: MailMessage[] = [];

  async send(message: MailMessage): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new MailerError();
    }
    this.sent.push(message);
  }

  reset(): void {
    this.sent.length = 0;
    this.failNext = false;
  }
}
