import type { Provider, Type } from "@nestjs/common";
import { CREDIT_NOTE_ISSUED_HOOK } from "@nolvi/invoicing";
import { RefundActionsService } from "./refund-actions.service";
import { RefundDispatchJob } from "./refund-dispatch.job";
import { RefundDispatchService } from "./refund-dispatch.service";
import { RefundIntentHook } from "./refund-intent.hook";
import { RefundReadService } from "./refund-read.service";
import { RefundController } from "./refund.controller";
import { RefundReconcileJob } from "./refund-reconcile.job";
import { RefundReconcileService } from "./refund-reconcile.service";
import { RefundRowsWriter } from "./refund-rows.writer";
import { RefundSyncService } from "./refund-sync.service";
import { RefundWebhookService } from "./refund-webhook.service";

// Tableaux DI du remboursement sur avoir (v1.4 phase 2). Pas de module Nest dédié : comme EINVOICING_*, les services sont
// des providers plats d'AppModule, qui étale ces deux tableaux. Les plans suivants les remplissent sans retoucher
// app.module.ts (envoi Stripe, relevé, webhook, lectures pour le web).
export const REFUND_PROVIDERS: Provider[] = [
  RefundRowsWriter,
  RefundIntentHook,
  RefundSyncService,
  RefundDispatchService,
  RefundDispatchJob,
  RefundWebhookService,
  RefundReconcileService,
  RefundReconcileJob,
  RefundReadService,
  RefundActionsService,
  // Le domaine invoicing appelle ce jeton dans sa transaction d'avoir (@Optional : nul sans cette liaison).
  { provide: CREDIT_NOTE_ISSUED_HOOK, useExisting: RefundIntentHook },
];
export const REFUND_CONTROLLERS: Type<unknown>[] = [RefundController];
