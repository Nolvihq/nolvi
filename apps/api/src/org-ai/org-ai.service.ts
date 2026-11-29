import { ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { forOrg } from "@kessel/db";
import { ACCOUNT_ERROR_CODE, type OrgAiSettingsDto } from "@kessel/shared";
import { InstanceConfigService } from "../instance/instance-config.service";
import { UsageService } from "../quotas/usage.service";

// Réglage IA par org (ONB-07, D-25 à D-27). Relu en base à chaque appel, sans cache : une désactivation
// vaut dès la requête suivante.
@Injectable()
export class OrgAiService {
  // @Inject explicite : esbuild (build + vitest) n'émet pas design:paramtypes -> token DI requis.
  constructor(
    @Inject(InstanceConfigService) private readonly instance: InstanceConfigService,
    @Inject(UsageService) private readonly usage: UsageService,
  ) {}

  private async readAiEnabled(orgId: string): Promise<boolean> {
    const org = await forOrg(orgId).organization.findUnique({
      where: { id: orgId },
      select: { aiEnabled: true },
    });
    return (org as { aiEnabled: boolean } | null)?.aiEnabled ?? false;
  }

  async getSettings(orgId: string): Promise<OrgAiSettingsDto> {
    const aiEnabled = await this.readAiEnabled(orgId);
    const { aiConfigured, ai } = this.instance.get();
    return {
      enabled: aiEnabled && aiConfigured,
      configured: aiConfigured,
      provider: ai.provider,
      model: ai.model,
      region: ai.region,
      modelStatus: ai.modelStatus,
      usage: await this.usage.summary(orgId),
    };
  }

  async setEnabled(orgId: string, enabled: boolean): Promise<OrgAiSettingsDto> {
    await forOrg(orgId).organization.update({ where: { id: orgId }, data: { aiEnabled: enabled } });
    return this.getSettings(orgId);
  }

  // Refus 403 avant toute réservation de quota et tout appel au fournisseur (T-04-29). Ne regarde que
  // le réglage de l'org : une instance sans clé garde son 503 existant.
  async assertEnabled(orgId: string): Promise<void> {
    if (!(await this.readAiEnabled(orgId))) {
      throw new ForbiddenException({
        code: ACCOUNT_ERROR_CODE.AI_DISABLED_FOR_ORG,
        message: "L'IA est désactivée pour cette organisation.",
        i18nKey: "api.org_ai.disabled",
      });
    }
  }
}
