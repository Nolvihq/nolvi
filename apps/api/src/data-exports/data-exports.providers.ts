import type { Provider, Type } from "@nestjs/common";
import { ExportMaintenanceJob } from "./export-maintenance.job";
import { ExportRunner } from "./export-runner";
import { InvoiceExportController } from "./invoice-export.controller";
import { InvoiceExportJob } from "./invoice-export.job";
import { InvoiceExportService } from "./invoice-export.service";
import { OrgExportController } from "./org-export.controller";
import { OrgExportService } from "./org-export.service";

// Pas de module Nest dédié : StorageService, PdfService, ProposalsService et InvoicePdfService sont des
// providers plats d'AppModule, non exportés. Les redéclarer créerait un second client MinIO et, au plan 16,
// un second Chromium. AppModule étale ces deux tableaux ; les plans 16 et 18 ne modifient que ce fichier.
export const DATA_EXPORTS_PROVIDERS: Provider[] = [ExportRunner, OrgExportService, InvoiceExportService, ExportMaintenanceJob, InvoiceExportJob];
export const DATA_EXPORTS_CONTROLLERS: Type<unknown>[] = [OrgExportController, InvoiceExportController];
