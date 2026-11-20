import { Module } from "@nestjs/common";
import { InstanceModule } from "../instance/instance.module";
import { AccessController } from "./access.controller";
import { AccessService } from "./access.service";

// Accès, acceptation des textes, assistant et checklist de premier lancement (v1.3 phase 4).
@Module({
  imports: [InstanceModule],
  controllers: [AccessController],
  providers: [AccessService],
  exports: [AccessService],
})
export class OnboardingModule {}
