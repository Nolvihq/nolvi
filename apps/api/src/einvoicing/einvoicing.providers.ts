import type { Provider, Type } from "@nestjs/common";
import { PA_PORT, SuperPdpAdapter } from "@kessel/einvoicing";
import { INVOICE_ISSUED_HOOK } from "@kessel/invoicing";
import { EInvoiceConnectionController } from "./einvoice-connection.controller";
import { EInvoiceConnectionService } from "./einvoice-connection.service";
import { TransmissionOutboxService } from "./transmission-outbox.service";
import { TransmissionReconcileJob } from "./transmission-reconcile.job";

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
  // Adaptateur réel en production ; bootTestApp surcharge toujours PA_PORT par le faux : aucun appel réel en test (D-03).
  { provide: PA_PORT, useFactory: () => new SuperPdpAdapter() },
];
export const EINVOICING_CONTROLLERS: Type<unknown>[] = [EInvoiceConnectionController];
