import { Module } from "@nestjs/common";
import { InstallCodeBootstrap } from "./install-code.bootstrap";
import { InstanceConfigService } from "./instance-config.service";
import { PublicSignupConfigController } from "./public-signup-config.controller";

// Configuration d'instance (v1.3 phase 4). Les plans suivants y ajoutent leurs providers et contrôleurs.
@Module({
  controllers: [PublicSignupConfigController],
  providers: [InstanceConfigService, InstallCodeBootstrap],
  exports: [InstanceConfigService],
})
export class InstanceModule {}
