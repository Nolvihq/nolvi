// Manifeste de l'export RGPD : une entrée par modèle de schema.prisma, incluse (avec son périmètre) ou exclue
// (avec la raison). export-manifest.spec.ts compare ces clés aux modèles du schéma : un modèle ajouté plus tard
// sans entrée fait échouer la suite.
//
// Les tables Better Auth (user, member, session, account, verification, invitation) ne sont pas dans le schéma
// Prisma : members.json est écrit à part, avec une liste de colonnes explicite (nom, email, rôle, date).

export type ExportScope =
  | { kind: "org" }
  | { kind: "parent"; parentTable: string; fk: string }
  | { kind: "self" };

export interface IncludedExportModel {
  include: true;
  /** Nom du fichier JSON dans l'archive, sans l'extension. */
  file: string;
  scope: ExportScope;
  /** Colonnes retirées de l'export (secrets, empreintes, jetons, clés de stockage internes). */
  omit: string[];
}

export interface ExcludedExportModel {
  include: false;
  /** Clé du catalogue `exports.json` qui porte la raison, dans la langue de l'organisation (I18N-01). */
  reasonKey: string;
}

export type ExportManifestEntry = IncludedExportModel | ExcludedExportModel;

function ofOrg(file: string, omit: string[] = []): IncludedExportModel {
  return { include: true, file, scope: { kind: "org" }, omit };
}

// Modèle sans colonne orgId, borné par l'orgId de son parent (même règle que forOrg dans tenant-client.ts).
function viaParent(file: string, parentTable: string, fk: string, omit: string[] = []): IncludedExportModel {
  return { include: true, file, scope: { kind: "parent", parentTable, fk }, omit };
}

function excluded(model: string): ExcludedExportModel {
  return { include: false, reasonKey: `exports.manifest.excluded.${model}` };
}

/** Modèles exclus de l'archive avec leur raison traduite par `translate` (clé de catalogue vers texte). */
export function excludedModelReasons(translate: (key: string) => string): { model: string; reason: string }[] {
  return Object.entries(EXPORT_MANIFEST).flatMap(([model, entry]) =>
    entry.include ? [] : [{ model, reason: translate(entry.reasonKey) }],
  );
}

export const EXPORT_MANIFEST: Record<string, ExportManifestEntry> = {
  Organization: { include: true, file: "organization", scope: { kind: "self" }, omit: [] },
  OrgNote: ofOrg("org-notes"),
  Contact: ofOrg("contacts"),
  ClientOrg: ofOrg("client-orgs"),
  Deal: ofOrg("deals"),
  DealActivity: viaParent("deal-activities", "Deal", "dealId"),
  Proposal: ofOrg("proposals", ["shareTokenHash"]),
  ProposalTemplate: ofOrg("proposal-templates"),
  PricingItem: ofOrg("pricing-items"),
  QuoteLine: viaParent("quote-lines", "Proposal", "proposalId"),
  ProposalEvent: viaParent("proposal-events", "Proposal", "proposalId"),
  Signature: viaParent("signatures", "Proposal", "proposalId", ["documentHash", "signedPdfKey"]),
  ProposalOutcome: viaParent("proposal-outcomes", "Proposal", "proposalId"),
  Project: ofOrg("projects"),
  Task: viaParent("tasks", "Project", "projectId"),
  TimeEntry: ofOrg("time-entries"),
  TimerSession: ofOrg("timer-sessions"),
  MemberProfile: ofOrg("member-profiles"),
  Invoice: ofOrg("invoices"),
  InvoiceLine: viaParent("invoice-lines", "Invoice", "invoiceId"),
  InvoiceCounter: ofOrg("invoice-counters"),
  Payment: ofOrg("payments", ["paymentTokenHash", "tokenExpiresAt", "tokenRevokedAt", "tokenKid"]),
  ApiKey: ofOrg("api-keys", ["keyHash"]),
  WebhookEndpoint: ofOrg("webhook-endpoints", ["secret"]),
  WebhookDelivery: viaParent("webhook-deliveries", "WebhookEndpoint", "webhookEndpointId"),
  PortalSession: viaParent("portal-sessions", "Contact", "contactId", ["tokenHash"]),
  PortalFile: ofOrg("portal-files", ["objectKey"]),
  UsageCounter: ofOrg("usage-counters"),
  McpConnection: ofOrg("mcp-connections"),
  McpAudit: ofOrg("mcp-audit"),
  // v1.3 phase 6 : les identifiants PA ne sont stockés que chiffrés et ne quittent jamais la base.
  EInvoiceConnection: ofOrg("einvoice-connection", ["credentialsCipher", "credentialsKeyId"]),
  // Clé de stockage interne de la copie figée omise (précédent PortalFile.objectKey).
  InvoiceTransmission: ofOrg("invoice-transmissions", ["frozenKey"]),
  InvoiceTransmissionEvent: ofOrg("invoice-transmission-events"),
  // v1.3 phase 7 : outbox de la notification d'encaissement (212), aucune colonne secrète.
  InvoiceCollectionNotice: ofOrg("invoice-collection-notices"),
  // v1.4 phase 2 : outbox du remboursement sur avoir et son journal. Le code d'échec est borné, aucun secret.
  Refund: ofOrg("refunds"),
  RefundEvent: ofOrg("refund-events"),
  // v1.4 phase 5 : relevés importés et crédits. Noms de payeurs et comptes masqués = données de l'org, exportées, rien d'omis.
  BankStatementImport: ofOrg("bank-statement-imports"),
  BankTransaction: ofOrg("bank-transactions"),
  InstanceState: excluded("InstanceState"),
  LegalAcceptance: excluded("LegalAcceptance"),
  OrgExport: excluded("OrgExport"),
  ProcessedStripeEvent: excluded("ProcessedStripeEvent"),
};
