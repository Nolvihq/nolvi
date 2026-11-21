import { Module } from "@nestjs/common";
import { InstallCodeBootstrap } from "./install-code.bootstrap";
import { InstanceConfigService } from "./instance-config.service";
import { LegalDocumentsService } from "../legal/legal-documents.service";
import { AltchaChallengeController } from "./altcha-challenge.controller";
import { PublicLegalController } from "./public-legal.controller";
import { PublicSignupConfigController } from "./public-signup-config.controller";

// Configuration d'instance (v1.3 phase 4). Les plans suivants y ajoutent leurs providers et contrôleurs.
@Module({
  controllers: [PublicSignupConfigController, PublicLegalController, AltchaChallengeController],
  providers: [InstanceConfigService, InstallCodeBootstrap, LegalDocumentsService],
  exports: [InstanceConfigService],
})
export class InstanceModule {}
