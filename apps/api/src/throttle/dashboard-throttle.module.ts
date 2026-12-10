import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { DashboardThrottlerGuard } from "./dashboard-throttler.guard";

// Limite de débit des routes à session. Importé APRÈS AuthModule.forRoot dans AppModule : son guard
// s'exécute après l'AuthGuard de Better Auth, qui attache la session.
@Module({ providers: [{ provide: APP_GUARD, useClass: DashboardThrottlerGuard }] })
export class DashboardThrottleModule {}
