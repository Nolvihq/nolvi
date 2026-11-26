import { ConflictException, ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { basePrisma, forOrg } from "@kessel/db";
import {
  ACCOUNT_ERROR_CODE,
  type AccessStateDto,
  type AcceptLegalInput,
  type LegalDocument,
  type PendingTerm,
} from "@kessel/shared";
import { InstanceConfigService } from "../instance/instance-config.service";
import { getMemberRole } from "../rbac/member-role";

const DOCUMENT_KIND = { terms: "TERMS", privacy: "PRIVACY" } as const;
// Ordre stable des textes dans la réponse : CGU puis politique de confidentialité.
const DOCUMENTS: readonly LegalDocument[] = ["terms", "privacy"];

// État d'accès d'un utilisateur et enregistrement de ses acceptations (RGPD-03, D-07, D-23).
//
// Échec fermé : aucune erreur n'est avalée. Si l'état ne peut pas être calculé, la requête échoue ;
// elle ne répond jamais « rien en attente ». Un texte est en attente dès qu'aucune ligne de l'utilisateur
// n'a exactement la version courante (compte sans ligne, ligne d'écriture échouée, compte antérieur).
// LegalAcceptance n'a pas d'orgId : toute lecture et toute écriture filtrent sur le userId de la session.
@Injectable()
export class AccessService {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(@Inject(InstanceConfigService) private readonly instance: InstanceConfigService) {}

  async getState(userId: string, orgId: string): Promise<AccessStateDto> {
    const role = await getMemberRole(orgId, userId);
    if (role === null) throw new ForbiddenException("Not a member of the active organization.");

    const [org, accepted] = await Promise.all([
      forOrg(orgId).organization.findUnique({
        where: { id: orgId },
        select: { name: true, onboardingCompletedAt: true },
      }),
      basePrisma.legalAcceptance.findMany({ where: { userId }, select: { document: true, version: true } }),
    ]);
    if (!org) throw new ForbiddenException("Active organization not found.");

    return {
      pendingTerms: this.pendingFrom(accepted),
      isFirstAcceptance: accepted.length === 0,
      onboardingCompleted: (org as { onboardingCompletedAt: Date | null }).onboardingCompletedAt !== null,
      orgName: (org as { name: string }).name,
      role,
    };
  }

  // Textes en attente d'un utilisateur : une seule requête, indépendante de l'org active (TermsGuard).
  async getPendingTerms(userId: string): Promise<PendingTerm[]> {
    const accepted = await basePrisma.legalAcceptance.findMany({ where: { userId }, select: { document: true, version: true } });
    return this.pendingFrom(accepted);
  }

  // Un texte est en attente dès qu'aucune ligne n'a exactement la version courante.
  private pendingFrom(accepted: { document: string; version: string }[]): PendingTerm[] {
    const current = this.instance.get().legalVersions;
    return DOCUMENTS.filter(
      (document) => !accepted.some((row) => row.document === DOCUMENT_KIND[document] && row.version === current[document]),
    ).map((document) => ({ document, version: current[document] }));
  }

  // Chaque version doit être la version courante : une acceptation d'un texte périmé prouverait autre chose
  // que ce que l'utilisateur a lu (T-04-40).
  async accept(userId: string, orgId: string, input: AcceptLegalInput): Promise<AccessStateDto> {
    const current = this.instance.get().legalVersions;
    for (const { document, version } of input.documents) {
      if (version !== current[document]) {
        throw new ConflictException({
          code: ACCOUNT_ERROR_CODE.LEGAL_VERSION_MISMATCH,
          i18nKey: "onboarding.terms.version_outdated",
          i18nArgs: { version },
          message: `La version ${version} des textes n'est plus la version en vigueur.`,
        });
      }
    }
    await basePrisma.legalAcceptance.createMany({
      data: input.documents.map(({ document, version }) => ({ userId, document: DOCUMENT_KIND[document], version })),
      skipDuplicates: true,
    });
    return this.getState(userId, orgId);
  }

  // D-12 : fin de l'assistant. Rejouable : la date de la première fin n'est jamais écrasée.
  // `organization` n'est pas scopée par forOrg : le filtre sur l'id de l'org de session est explicite.
  async completeOnboarding(userId: string, orgId: string): Promise<AccessStateDto> {
    await forOrg(orgId).organization.updateMany({
      where: { id: orgId, onboardingCompletedAt: null },
      data: { onboardingCompletedAt: new Date() },
    });
    return this.getState(userId, orgId);
  }
}
