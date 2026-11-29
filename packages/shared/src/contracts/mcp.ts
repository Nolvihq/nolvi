// Contrat partagé du pilotage par assistant IA (v1.3 Phase 5, MCP-01..04) : DTO de l'API et du web.
// TypeScript pur, sans dépendance Node.

// Scopes OAuth du serveur MCP. L'écriture est un scope à part (D-01) ; offline_access donne le jeton de rafraîchissement.
export const MCP_SCOPES = ["kessel:read", "kessel:write", "offline_access"] as const;
export type McpScope = (typeof MCP_SCOPES)[number];
export const MCP_WRITE_SCOPE = "kessel:write";

// Connexion d'assistant (D-03) : un utilisateur, une application, une seule organisation.
export interface McpConnectionDto {
  id: string;
  clientName: string;
  userId: string;
  userLabel: string;
  readOnly: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

// Réglage MCP de l'organisation (D-05).
export interface McpSettingsDto {
  enabled: boolean;
  url: string;
  publicUrlIsLocal: boolean;
}
export interface UpdateMcpSettingsRequest {
  enabled: boolean;
}

// Écran de consentement : ce que l'application demande, au nom de qui.
export interface McpConsentContextDto {
  clientName: string;
  redirectUri: string;
  orgName: string;
  role: "owner" | "member" | "viewer";
  requestedWrite: boolean;
  mcpEnabled: boolean;
}
export interface McpConsentDecision {
  accept: boolean;
  readOnly: boolean;
}
export interface McpConsentResult {
  redirectTo: string;
}

export const MCP_ERROR_CODE = {
  MCP_DISABLED: "MCP_DISABLED",
  CONSENT_INVALID: "CONSENT_INVALID",
  NO_ORGANIZATION: "NO_ORGANIZATION",
} as const;
export type McpErrorCode = (typeof MCP_ERROR_CODE)[keyof typeof MCP_ERROR_CODE];
