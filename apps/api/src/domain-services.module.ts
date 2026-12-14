import { Module } from "@nestjs/common";
import { CrmService } from "@nolvi/crm";
import {
  DeliveryService,
  OutcomeService,
  PdfService,
  ProposalsService,
  SigningService,
  StorageService,
} from "@nolvi/proposals";
import { ProjectsService } from "@nolvi/projects";

// Services de domaine utilisés à la fois par AppModule et par V1Module (/api/v1).
// Déclarés UNE fois ici et exportés : chaque module qui les fournissait lui-même en créait sa propre instance,
// donc deux Chromium (PdfService), deux clients MinIO (StorageService) et deux chargements du certificat
// de signature (SigningService) dans le même processus.
const SHARED_DOMAIN_SERVICES = [
  CrmService,
  PdfService,
  ProposalsService,
  SigningService,
  StorageService,
  DeliveryService,
  OutcomeService,
  ProjectsService,
];

@Module({
  providers: SHARED_DOMAIN_SERVICES,
  exports: SHARED_DOMAIN_SERVICES,
})
export class DomainServicesModule {}
