// Manifeste de l'export RGPD : une entrée par modèle de schema.prisma, incluse (avec son périmètre) ou exclue
// (avec la raison). export-manifest.spec.ts compare ces clés aux modèles du schéma.

export type ExportScope =
  | { kind: "org" }
  | { kind: "parent"; parentTable: string; fk: string }
  | { kind: "self" };

export interface IncludedExportModel {
  include: true;
  /** Nom du fichier JSON dans l'archive, sans l'extension. */
  file: string;
  scope: ExportScope;
  /** Colonnes retirées de l'export (secrets, empreintes, jetons). */
  omit: string[];
}

export interface ExcludedExportModel {
  include: false;
  reason: string;
}

export type ExportManifestEntry = IncludedExportModel | ExcludedExportModel;

export const EXPORT_MANIFEST: Record<string, ExportManifestEntry> = {
  Organization: { include: true, file: "organization", scope: { kind: "self" }, omit: [] },
  Contact: { include: true, file: "contacts", scope: { kind: "org" }, omit: [] },
};
