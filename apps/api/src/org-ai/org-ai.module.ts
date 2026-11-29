import { Module } from "@nestjs/common";
import { InstanceModule } from "../instance/instance.module";
import { UsageService } from "../quotas/usage.service";
import { OrgAiController } from "./org-ai.controller";
import { OrgAiService } from "./org-ai.service";

// Réglage IA par org et quotas mensuels (v1.3 phase 4).
@Module({
  imports: [InstanceModule],
  controllers: [OrgAiController],
  providers: [OrgAiService, UsageService],
  exports: [OrgAiService, UsageService],
})
export class OrgAiModule {}
