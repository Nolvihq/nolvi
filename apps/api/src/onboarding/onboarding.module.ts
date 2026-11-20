import { Module } from "@nestjs/common";
import { InstanceModule } from "../instance/instance.module";
import { AccessController } from "./access.controller";
import { AccessService } from "./access.service";
import { ChecklistService } from "./checklist.service";
import { OnboardingController } from "./onboarding.controller";

// Accès, acceptation des textes, assistant et checklist de premier lancement (v1.3 phase 4).
@Module({
  imports: [InstanceModule],
  controllers: [AccessController, OnboardingController],
  providers: [AccessService, ChecklistService],
  exports: [AccessService],
})
export class OnboardingModule {}
