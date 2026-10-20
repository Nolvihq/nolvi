import { Body, Controller, HttpCode, Inject, Logger, Param, Post, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { auth } from "@kessel/auth";
import { basePrisma } from "@kessel/db";
import { OrgScopeGuard } from "../auth/org-scope.guard";
import { MAILER, MailerError, type MailerPort } from "../mail/mailer.port";
import { resolveMailLocale } from "../mail/templates/mail-helpers";
import { renderPortalEmail } from "../mail/templates/templates";
import { resolveOrgContactEmail } from "../shared/org-contact";
import { requireOrg } from "../shared/require-org";
import { IssuePortalAccessDto } from "./dto/issue-portal-access.dto";
import { PortalAuthService } from "./portal-auth.service";

const ISSUE_LIMIT = 10;
const ISSUE_TTL_MS = 60_000;

// POST /api/portal/issue/:contactId — endpoint AGENCE pour émettre un magic link portail.
//
// Sécurité :
//  - @UseGuards(OrgScopeGuard) : s'assure qu'une org active est dans la session Better Auth.
//  - requireOrg(session) : extrait l'orgId canonique (source unique Better Auth).
//  - issueMagicLink vérifie que contactId appartient à l'org (anti-IDOR T-4-idor).
//  - 404 si le contact n'appartient pas à l'org (pas de distinguo sur l'existence).
//
// D-06.4 : avec `sendEmail: true`, le lien est aussi envoyé à l'email du contact. Le lien est TOUJOURS renvoyé
// (copier-coller) : sans SMTP, contact sans email ou échec d'envoi -> `emailSent: false`, jamais d'erreur.
// D-07 : aucun log du lien ni du token. Reply-To = Organization.contactEmail seul (D-08).

@Controller("api/portal")
@UseGuards(OrgScopeGuard)
export class PortalIssueController {
  private readonly logger = new Logger(PortalIssueController.name);

  constructor(
    @Inject(PortalAuthService) private readonly portalAuth: PortalAuthService,
    @Inject(MAILER) private readonly mailer: MailerPort,
  ) {}

  @Post("issue/:contactId")
  @HttpCode(201)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: ISSUE_LIMIT, ttl: ISSUE_TTL_MS } })
  async issue(
    @Param("contactId") contactId: string,
    @Session() session: UserSession<typeof auth>,
    @Body() dto?: IssuePortalAccessDto,
  ): Promise<{ link: string; emailSent: boolean }> {
    const orgId = requireOrg(session);
    const { link } = await this.portalAuth.issueMagicLink(contactId, orgId);
    const emailSent = dto?.sendEmail ? await this.trySendEmail(orgId, contactId, link, dto.locale) : false;
    return { link, emailSent };
  }

  private async trySendEmail(
    orgId: string,
    contactId: string,
    link: string,
    locale: string | undefined,
  ): Promise<boolean> {
    if (!this.mailer.configured) return false;
    const contact = await basePrisma.contact.findFirst({ where: { id: contactId, orgId } });
    if (!contact?.email) return false;
    const org = await basePrisma.organization.findUnique({
      where: { id: orgId },
      select: { name: true, logo: true, brandColor: true, defaultLocale: true },
    });
    if (!org) return false;

    const rendered = renderPortalEmail(
      { branding: { orgName: org.name, logo: org.logo, brandColor: org.brandColor }, portalUrl: link },
      resolveMailLocale(locale ?? org.defaultLocale),
    );
    const contactEmail = await resolveOrgContactEmail(orgId);
    try {
      await this.mailer.send({
        to: contact.email,
        ...rendered,
        fromName: org.name,
        ...(contactEmail ? { replyTo: contactEmail } : {}),
        meta: { kind: "portal-access", resourceId: contactId },
      });
      return true;
    } catch (err) {
      if (!(err instanceof MailerError)) throw err;
      this.logger.warn(`Accès portail non envoyé : contact ${contactId}`);
      return false;
    }
  }
}
