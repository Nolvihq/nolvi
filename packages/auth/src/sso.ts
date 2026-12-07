import { sso } from "@better-auth/sso";

// Connexion unique (SSO) OIDC générique : @better-auth/sso 1.7.28, au même numéro que better-auth (D1).
//
// Le plugin crée la table `ssoProvider` (par runBetterAuthMigrations, jamais par Prisma) et expose la connexion
// `/sign-in/sso` et le retour `/sso/callback/:providerId`. Ses valeurs par défaut les plus dangereuses sont fermées ici :
// - un seul fournisseur par compte (D8, défense en profondeur : la règle « un par organisation » vit dans le contrôleur) ;
// - aucun ajout de membre à partir du domaine de l'email (le domaine restreint, il n'aiguille pas, D2) ;
// - aucune route de gestion en HTTP : seul le contrôleur Nest réservé au propriétaire crée, modifie et supprime un
//   fournisseur, en appelant `auth.api.*` (disabledPaths ne s'applique qu'au routeur HTTP, pas aux appels serveur).
// Le SAML reste hors de l'édition gratuite (D7) : la route de métadonnées est fermée ici, les autres par un hook avant.

// Chemins fermés en HTTP (correspondance exacte, sans le préfixe /api/auth).
export const SSO_DISABLED_PATHS = [
  // Gestion des fournisseurs : réservée au contrôleur du propriétaire.
  "/sso/register",
  "/sso/providers",
  "/sso/get-provider",
  "/sso/update-provider",
  "/sso/delete-provider",
  // Vérification de domaine : inutilisée, le domaine est une restriction et non un aiguillage (D2).
  "/sso/request-domain-verification",
  "/sso/verify-domain",
  // Métadonnées du fournisseur de service SAML : fermées en édition gratuite (D7).
  "/sso/saml2/sp/metadata",
  // Retour partagé : inutilisé, aucune option `redirectURI` n'est posée (chaque fournisseur a son retour dédié).
  "/sso/callback",
] as const;

// Rôle donné par défaut à un compte créé à la première connexion (D3).
const DEFAULT_JIT_ROLE = "viewer";

export function ssoPlugin() {
  return sso({
    providersLimit: 1,
    organizationProvisioning: { disabled: true },
    schema: {
      ssoProvider: {
        additionalFields: {
          // Création du compte et de l'adhésion à la première connexion (D3) : fermé tant que le propriétaire ne l'ouvre pas.
          jitEnabled: { type: "boolean", required: false, defaultValue: false },
          jitRole: { type: "string", required: false, defaultValue: DEFAULT_JIT_ROLE },
        },
      },
    },
  });
}
