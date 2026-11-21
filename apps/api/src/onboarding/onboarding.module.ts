import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { InstanceModule } from "../instance/instance.module";
import { AccessController } from "./access.controller";
import { AccessService } from "./access.service";
import { ChecklistService } from "./checklist.service";
import { OnboardingController } from "./onboarding.controller";
import { TermsGuard } from "./terms.guard";

// Accès, acceptation des textes, assistant et checklist de premier lancement (v1.3 phase 4).
// TermsGuard est un APP_GUARD global (RGPD-03). Ordre : ce module est importé APRÈS AuthModule.forRoot dans
// AppModule, donc son guard s'exécute après l'AuthGuard de Better Auth, qui attache la session.
@Module({
  imports: [InstanceModule],
  controllers: [AccessController, OnboardingController],
  providers: [AccessService, ChecklistService, { provide: APP_GUARD, useClass: TermsGuard }],
  exports: [AccessService],
})
export class OnboardingModule {}
