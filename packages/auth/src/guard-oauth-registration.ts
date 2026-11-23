import type { BetterAuthPlugin } from "better-auth";

// Squelette de la phase RED : aucune règle encore, les tests échouent sur leurs assertions.
export interface RegistrationRefusal {
  error: "invalid_redirect_uri" | "invalid_client_metadata";
  description: string;
}

export function extraRedirectUris(_env: NodeJS.ProcessEnv = process.env): string[] {
  return [];
}

export function isAllowedRedirectUri(_uri: string, _extra: string[]): boolean {
  return false;
}

export function validateRegistrationBody(_body: unknown, _extra: string[]): RegistrationRefusal | null {
  return null;
}

export const guardOAuthRegistration = {
  id: "kessel-guard-oauth-registration",
  hooks: { before: [{ matcher: (_ctx: { path?: string }) => false, handler: async () => undefined }] },
} satisfies BetterAuthPlugin as unknown as {
  id: string;
  hooks: { before: Array<{ matcher: (ctx: { path?: string }) => boolean; handler: unknown }> };
};
