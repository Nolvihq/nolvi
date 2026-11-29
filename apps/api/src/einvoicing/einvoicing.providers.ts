import type { Provider, Type } from "@nestjs/common";
import { PA_PORT, SuperPdpAdapter } from "@kessel/einvoicing";
import { INVOICE_ISSUED_HOOK } from "@kessel/invoicing";
import { CollectionDispatchJob } from "./collection-dispatch.job";
import { CollectionDispatchService } from "./collection-dispatch.service";
import { CollectionNoticeService } from "./collection-notice.service";
import { EInvoiceConnectionController } from "./einvoice-connection.controller";
import { EInvoiceConnectionService } from "./einvoice-connection.service";
import { EInvoicingReadinessController } from "./readiness.controller";
import { EInvoicingReadinessService } from "./readiness.service";
import { TransmissionController } from "./transmission.controller";
import { TransmissionDispatchJob } from "./transmission-dispatch.job";
import { TransmissionDispatchService } from "./transmission-dispatch.service";
import { TransmissionEventsWriter } from "./transmission-events.writer";
import { TransmissionPollJob } from "./transmission-poll.job";
import { TransmissionPollService } from "./transmission-poll.service";
import { TransmissionReadService } from "./transmission-read.service";
import { TransmissionOutboxService } from "./transmission-outbox.service";
import { TransmissionReconcileJob } from "./transmission-reconcile.job";
import { TransmissionRulesService } from "./transmission-rules.service";

// Tableaux DI de la facturation électronique (v1.3 phase 6, piste A). Pas de module Nest dédié : comme
// DATA_EXPORTS_*, StorageService et les services de facture sont des providers plats d'AppModule.
// AppModule étale ces deux tableaux ; les plans de la phase les remplissent sans retoucher app.module.ts :
// crochet d'émission et rattrapage (06-03), connexion et PA_PORT réel (06-04), envoi et renvoi (06-05),
// relevé et lecture (06-06). Tant que PA_PORT n'est pas lié à l'adaptateur réel, bootTestApp le remplace par un faux.
export const EINVOICING_PROVIDERS: Provider[] = [
  TransmissionOutboxService,
  TransmissionReconcileJob,
  // Le domaine invoicing appelle ce jeton dans sa transaction d'émission (@Optional : nul sans cette liaison).
  { provide: INVOICE_ISSUED_HOOK, useExisting: TransmissionOutboxService },
  EInvoiceConnectionService,
  // Envoi à la PA (06-05) : rédacteur d'événements partagé avec le relevé (06-06), service et cron chaque minute.
  TransmissionEventsWriter,
  TransmissionDispatchService,
  TransmissionDispatchJob,
  // Relevé des événements de la PA toutes les 2 minutes (06-06) et lectures pour le web.
  TransmissionPollService,
  TransmissionPollJob,
  TransmissionReadService,
  // Drapeaux calculés côté serveur pour le détail de facture et la garde d'émission (07-06, D-08, D-14).
  TransmissionRulesService,
  // État de préparation « prêt pour le 1er septembre 2027 », calculé à la demande (07-07, D-11).
  EInvoicingReadinessService,
  // Notice d'encaissement (212) créée dans la transaction du paiement, plus son rattrapage (07-09, D-01).
  CollectionNoticeService,
  // Envoi des notices 212 en file, depuis un cron chaque minute (07-10, D-01, D-05).
  CollectionDispatchService,
  CollectionDispatchJob,
  // Adaptateur réel en production ; bootTestApp surcharge toujours PA_PORT par le faux : aucun appel réel en test (D-03).
  { provide: PA_PORT, useFactory: () => new SuperPdpAdapter() },
];
export const EINVOICING_CONTROLLERS: Type<unknown>[] = [
  EInvoiceConnectionController,
  TransmissionController,
  EInvoicingReadinessController,
];
