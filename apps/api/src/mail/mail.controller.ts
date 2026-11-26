import {
  BadGatewayException,
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Post,
  UseGuards,
} from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { OrgRoles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import { basePrisma } from "@kessel/db";
import { requireOrg } from "../shared/require-org";
import { SendTestEmailDto } from "./dto/send-test-email.dto";
import { MAILER, MailerError, type MailerPort } from "./mailer.port";
import { resolveMailLocale } from "./templates/mail-helpers";
import { renderTestEmail } from "./templates/templates";

const TEST_EMAIL_LIMIT = 5;
const TEST_EMAIL_TTL_MS = 60_000;

// Statut + email de test SMTP (PROD-06, D-07, D-08).
// Le statut n'expose qu'un booléen : jamais d'hôte, d'utilisateur ni de détail de configuration (T-01-40).
// Reply-To = Organization.contactEmail saisi, sinon absent : aucun repli sur l'email de l'owner (T-01-72).
@Controller("api/settings/email")
@UseGuards(ThrottlerGuard)
export class MailController {
  constructor(@Inject(MAILER) private readonly mailer: MailerPort) {}

  @Get("status")
  status(): { configured: boolean } {
    return { configured: this.mailer.configured };
  }

  @OrgRoles(["owner"])
  @Throttle({ default: { limit: TEST_EMAIL_LIMIT, ttl: TEST_EMAIL_TTL_MS } })
  @Post("test")
  async sendTest(
    @Session() session: UserSession<typeof auth>,
    @Body() dto: SendTestEmailDto,
  ): Promise<{ sent: true; to: string }> {
    const orgId = requireOrg(session);
    if (!this.mailer.configured) {
      throw new ConflictException({ message: "SMTP non configuré", i18nKey: "mail.smtp_not_configured" });
    }

    const org = await basePrisma.organization.findUnique({
      where: { id: orgId },
      select: { name: true, logo: true, brandColor: true, defaultLocale: true, contactEmail: true },
    });
    if (!org) throw new NotFoundException({ message: "Organisation introuvable", i18nKey: "mail.org_not_found" });

    const to = dto.to ?? session.user.email;
    const rendered = renderTestEmail(
      { branding: { orgName: org.name, logo: org.logo, brandColor: org.brandColor } },
      resolveMailLocale(org.defaultLocale),
    );
    try {
      await this.mailer.send({
        to,
        ...rendered,
        fromName: org.name,
        ...(org.contactEmail ? { replyTo: org.contactEmail } : {}),
        meta: { kind: "test", resourceId: orgId },
      });
    } catch (err) {
      if (err instanceof MailerError) {
        throw new BadGatewayException({
          message: "Échec de l'envoi. Vérifiez la configuration SMTP ou réessayez.",
          i18nKey: "mail.send_failed",
        });
      }
      throw err;
    }
    return { sent: true, to };
  }
}
