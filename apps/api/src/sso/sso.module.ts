import { Module } from "@nestjs/common";
import { SsoController } from "./sso.controller";
import { SsoService } from "./sso.service";

// Configuration de la connexion unique par l'owner (phase 02.2, SSO-01).
@Module({
  controllers: [SsoController],
  providers: [SsoService],
})
export class SsoModule {}
