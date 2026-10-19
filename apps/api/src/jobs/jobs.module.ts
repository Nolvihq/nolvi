import { Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { AdvisoryLockService } from "./advisory-lock.service";

// jobs.module.ts — squelette de planification (phases 3/5/6 y ajouteront leurs crons).
//
// Le forRoot du ScheduleModule ne doit être importé qu'ICI, une seule fois (sinon jobs dupliqués).
// Aucun job cron en phase 1. Les phases suivantes déclareront un décorateur Cron
// (pattern, { name, timeZone: "Europe/Paris", waitForCompletion: true })
// et envelopperont le corps dans AdvisoryLockService.runExclusive (multi-instances).
// Pas de BullMQ (hors périmètre).
@Module({
  imports: [ScheduleModule.forRoot()],
  providers: [AdvisoryLockService],
  exports: [AdvisoryLockService],
})
export class JobsModule {}
