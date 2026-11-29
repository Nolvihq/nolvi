import { Global, Module } from "@nestjs/common";
import { AuthMailBridge } from "./auth-mail-bridge";
import { MailController } from "./mail.controller";
import { MAILER } from "./mailer.port";
import { mailerProvider } from "./mailer.provider";

// Mailer global : SMTP si configuré, sinon mode console (D-07). Les modules d'envoi injectent MAILER.
@Global()
@Module({
  providers: [mailerProvider, AuthMailBridge],
  controllers: [MailController],
  exports: [MAILER],
})
export class MailModule {}
