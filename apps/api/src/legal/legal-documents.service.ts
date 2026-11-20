import { Inject, Injectable } from "@nestjs/common";
import type { LegalDocument, LegalDocumentDto } from "@kessel/shared";
import { InstanceConfigService } from "../instance/instance-config.service";
import { buildProcessors } from "./processors";
import { PRIVACY_TEMPLATE } from "./templates/privacy.template";
import { TERMS_TEMPLATE } from "./templates/terms.template";

const TEMPLATES: Record<LegalDocument, string> = { terms: TERMS_TEMPLATE, privacy: PRIVACY_TEMPLATE };

const TITLES: Record<LegalDocument, string> = {
  terms: "Conditions d'utilisation",
  privacy: "Politique de confidentialité",
};

// Textes légaux publics (D-22, D-23) : version lue de la config d'instance à chaque appel.
@Injectable()
export class LegalDocumentsService {
  constructor(@Inject(InstanceConfigService) private readonly instance: InstanceConfigService) {}

  async get(document: LegalDocument): Promise<LegalDocumentDto> {
    const config = this.instance.get();
    return {
      document,
      title: TITLES[document],
      version: config.legalVersions[document],
      markdown: TEMPLATES[document],
      isTemplate: true,
      processors: document === "privacy" ? buildProcessors(config) : null,
    };
  }
}
