// PortalFileDto — réponse pour GET /portal/files (PORT-05).
// contactId + orgId inclus pour permettre les assertions d'isolation cross-contact/cross-org en test.
// presignedUrl : URL temporaire MinIO (TTL 5 min) en mode s3 — JAMAIS loggée (T-8-presign) ; en mode local, le chemin
// same-origin /portal/files/:id/download servi par l'API (le nom du champ reste, aucun changement de contrat).
export interface PortalFileDto {
  id: string;
  contactId: string;
  orgId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: string;
  presignedUrl: string;
}
