import { betterAuth, getCurrentAdapter } from "better-auth";
import { organization } from "better-auth/plugins";
import { Pool } from "pg";
import { RESET_LINK_TTL_SECONDS, VERIFICATION_LINK_TTL_SECONDS, resolveInstanceConfig } from "@nolvi/shared";
import { consumeInstallCode } from "./install-code";
import { ensureUserOrganization, recordLegalAcceptance } from "./ensure-organization";
import { blockInvitations } from "./block-invitations";
import { blockOrgUpdate } from "./block-org-update";
import { retainRequestClones } from "./retain-request-clones";
import { verifyLinkGuard } from "./verify-link-guard";
import { createSignupGateHook, type CaptchaCheck } from "./signup-gate";
import { altchaSecretFromEnv, verifyAltchaPayload } from "./captcha";
import { authMailLocaleFromRequest, authMailer } from "./mail-bridge";
import { describeError, formatLoggedError } from "./describe-error";
import { resolveTrustedOrigins } from "./trusted-origins";
import { oauthPlugins } from "./oauth";
import { guardOAuthRegistration } from "./guard-oauth-registration";
import {
  SSO_DISABLED_PATHS,
  isSsoUserCreation,
  markSsoUserCreation,
  ssoCallbackProviderId,
  ssoPlugin,
  ssoSessionOrganization,
} from "./sso";
import { ssoGuards } from "./sso-guards";

// Instance Better Auth — SOURCE CANONIQUE de l'identité organisation (FOUND-01/02/03).
//
// Le plugin `organization` POSSÈDE et crée les tables `organization` / `member` / `role`
// et expose `activeOrganizationId` en session. C'est CET id (`organization.id`) que le model
// Prisma Organization MAPPE (@@map, Plan 02) et que `forOrg(session.activeOrganizationId)`
// (Plan 03) filtre — un seul espace d'id org (mitigation T-1-10, pas d'isolation fantôme).
//
// Better Auth pointe le MÊME Postgres que Prisma (DATABASE_URL — A1) : un seul datastore.
// On lui passe directement un pool `pg` ; Better Auth détecte le dialecte Postgres (Kysely interne)
// et stocke les sessions en DB (string, pas JWT vendor — V3 session management).
//
// ORDRE : migrations Prisma versionnées (migrate deploy, crée `organization`) puis runBetterAuthMigrations() additif.

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  throw new Error(
    "DATABASE_URL is not configured. Set it in your environment (.env) — see .env.example.",
  );
}

// BETTER_AUTH_SECRET : clé de signature des sessions/cookies. JAMAIS hardcodée (CLAUDE.md security).
// En dev/test, Better Auth génère une clé éphémère si absente ; en prod elle DOIT être fournie.
const authPool = new Pool({ connectionString: DATABASE_URL });
// Sans écouteur, une connexion inactive coupée par le serveur (redémarrage de Postgres, 57P01) devient un
// événement `error` non géré qui fait tomber le process. Le pool retire la connexion et en ouvre une autre.
authPool.on("error", (error) => {
  console.warn("Nolvi : connexion Postgres inactive perdue (pool Better Auth)", formatLoggedError(error));
});

// Origines de confiance (anti-CSRF) : voir trusted-origins.ts (vide par défaut en production).
const trustedOrigins = resolveTrustedOrigins(process.env);

// Réparation d'un compte sans adhésion. Pendant un signup, ce hook tourne dans la transaction : sur une
// autre connexion, la ligne user n'est pas encore visible et l'INSERT de member violerait la clé étrangère.
// Invisible : on renvoie null, le hook `user.create.after` crée l'org une fois le signup committé.
async function repairMissingOrganization(userId: string): Promise<string | null> {
  const visible = await authPool.query<{ name: string | null; email: string }>(
    `SELECT name, email FROM "user" WHERE id = $1`,
    [userId],
  );
  const user = visible.rows[0];
  if (!user) return null;
  return ensureUserOrganization(authPool, {
    userId,
    name: user.name?.trim() || user.email,
  });
}

// `requireEmailVerification` est statique dans Better Auth : dérivé une fois de SMTP_HOST à l'import (D-03).
// Sans SMTP, une instance ne peut pas vérifier d'email : le compte est créé vérifié (user.create.before).
const smtpConfigured = resolveInstanceConfig(process.env).smtpConfigured;

const ABUSE_WINDOW_SECONDS = 3600;
const ABUSE_MAX_PER_WINDOW = 5;

// Connexion SSO et retour du fournisseur (T-02.2-20, RESEARCH Pitfall 9) : chacune appelle le fournisseur d'identité
// (jetons, jwks, userinfo). 20 par minute et par IP laissent passer un bureau derrière une seule NAT à 9 h, et la règle
// remplace celle de Better Auth sur /sign-in/* (3 par 10 s), trop serrée pour ce parcours.
const SSO_WINDOW_SECONDS = 60;
const SSO_MAX_PER_WINDOW = 20;

// Captcha ALTCHA (ONB-03) : désactivé → "off". Activé → la charge `captchaPayload` doit être une solution fraîche
// et jamais vue ; tout le reste (charge absente, altérée, expirée, rejouée, secret manquant) échoue fermé.
async function verifyCaptchaFromEnv(body: Record<string, unknown>): Promise<CaptchaCheck> {
  if (!resolveInstanceConfig(process.env).captchaEnabled) return "off";
  const secret = altchaSecretFromEnv(process.env);
  if (secret === null) return "invalid";
  return (await verifyAltchaPayload(body.captchaPayload, secret)) ? "valid" : "invalid";
}

export const auth = betterAuth({
  database: authPool, // MÊME Postgres que Prisma (un seul datastore, un seul espace d'id org)
  secret: process.env.BETTER_AUTH_SECRET, // via env uniquement, jamais en clair
  trustedOrigins, // en plus de l'origine baseURL, toujours fiable
  // FOUND-02 : signup/login email+password, sessions DB. ONB-01 : compte actif après vérification de l'email
  // (avec SMTP). ONB-02 : réinitialisation par email, jeton à usage unique, sessions existantes révoquées.
  // Les envois ne sont pas attendus (authMailer ne rejette jamais) : un `await` ferait dépendre le temps de
  // réponse de l'existence du compte (T-04-36). Les liens ne passent que par le MAILER, jamais par un journal.
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: smtpConfigured,
    minPasswordLength: 8,
    maxPasswordLength: 128,
    sendResetPassword: async ({ user, url }, request) => {
      void authMailer.sendReset({ to: user.email, url, locale: authMailLocaleFromRequest(request) });
    },
    resetPasswordTokenExpiresIn: RESET_LINK_TTL_SECONDS,
    revokeSessionsOnPasswordReset: true,
  },
  emailVerification: {
    sendOnSignUp: smtpConfigured,
    expiresIn: VERIFICATION_LINK_TTL_SECONDS,
    autoSignInAfterVerification: false,
    sendVerificationEmail: async ({ user, url }, request) => {
      void authMailer.sendVerification({ to: user.email, url, locale: authMailLocaleFromRequest(request) });
    },
  },
  // Limite de débit (T-04-19) : active en production seulement, stockage mémoire (instance unique, remise
  // à zéro au redémarrage acceptée). Les connexions gardent la règle par défaut de Better Auth.
  rateLimit: {
    enabled: process.env.NODE_ENV === "production",
    customRules: {
      "/sign-up/email": { window: ABUSE_WINDOW_SECONDS, max: ABUSE_MAX_PER_WINDOW },
      "/request-password-reset": { window: ABUSE_WINDOW_SECONDS, max: ABUSE_MAX_PER_WINDOW },
      "/send-verification-email": { window: ABUSE_WINDOW_SECONDS, max: ABUSE_MAX_PER_WINDOW },
      "/sign-in/sso": { window: SSO_WINDOW_SECONDS, max: SSO_MAX_PER_WINDOW },
      "/sso/callback/*": { window: SSO_WINDOW_SECONDS, max: SSO_MAX_PER_WINDOW },
    },
  },
  // Caddy pose X-Forwarded-For (T-04-22) : sans lui toutes les requêtes partageraient l'IP du proxy.
  advanced: { ipAddress: { ipAddressHeaders: ["x-forwarded-for"] } },
  // FOUND-01/03 : source canonique org + rôles owner/admin/member. Une seule org par compte, créée par
  // Nolvi (D-10, T-04-20) : la création publique et la suppression natives sont fermées (la suppression
  // passe par la route dédiée du plan 19). deleteUser n'est pas activé : la route native est désactivée.
  // Les invitations sont fermées aussi (blockInvitations) : une 2e adhésion contredirait D-10. La mise à jour
  // native de l'org l'est aussi (blockOrgUpdate) : les réglages passent par la validation du DTO Nest.
  plugins: [
    retainRequestClones,
    organization({ allowUserToCreateOrganization: false, disableOrganizationDeletion: true }),
    blockInvitations,
    blockOrgUpdate,
    verifyLinkGuard,
    // Serveur d'autorisation OAuth des connecteurs d'assistants (MCP-04) : jwt() + oauthProvider(), enregistrement
    // dynamique borné aux redirections connues.
    guardOAuthRegistration,
    ...oauthPlugins(),
    // Garde SSO avant le plugin : SAML fermé (D7), connexion par identifiant de fournisseur seulement (D5).
    ssoGuards,
    // Connexion unique OIDC : provisionnement d'adhésion fermé, gestion HTTP fermée (voir sso.ts).
    ssoPlugin(),
  ],
  // /token (plugin JWT) est fermée : seul /oauth2/token émet des jetons (audience /mcp). /oauth2/consent (HTTP) l'est
  // aussi : le consentement ne passe que par POST /api/mcp/consent, qui applique interrupteur, rôle et connexion.
  // Les routes natives de gestion SSO le sont aussi (SSO_DISABLED_PATHS) : la gestion passe par le contrôleur du propriétaire.
  disabledPaths: ["/token", "/oauth2/consent", ...SSO_DISABLED_PATHS],
  // Porte d'inscription : mode, code d'installation, captcha, acceptation. Config relue à chaque requête.
  hooks: {
    before: createSignupGateHook({
      countUsers: async () => {
        const res = await authPool.query<{ n: number }>(`SELECT count(*)::int AS n FROM "user"`);
        return res.rows[0]?.n ?? 0;
      },
      verifyCaptcha: verifyCaptchaFromEnv,
    }),
  },
  databaseHooks: {
    // Bootstrap org (FOUND-01/03) : chaque nouvel utilisateur reçoit SON organisation + membership
    // owner. Les 2 INSERT (organization + member) s'exécutent dans une transaction atomique : si le
    // 2e INSERT échoue, ROLLBACK garantit qu'aucune org orpheline n'est laissée en base. Le slug
    // dérive de l'id user (unicité garantie par la contrainte user.id). Fail-closed : l'erreur est
    // re-propagée pour que le signup échoue proprement plutôt que de créer un user sans membership.
    // Colonnes Better Auth en camelCase -> identifiants SQL quotés.
    // ORDRE (piège Better Auth) : le signup s'exécute dans runWithTransaction ; ce hook est mis en
    // file (queueAfterTransactionHook) et ne s'exécute QU'APRÈS le COMMIT — donc APRÈS la création de
    // la session. session.create.before (ci-dessous) s'exécute dans la transaction, sur une autre
    // connexion : il ne voit ni le member ni l'org encore absents → activeOrganizationId null au signup.
    // D'où le UPDATE session ci-dessous (même transaction que les INSERT) : la session du signup,
    // désormais committée, reçoit l'org bootstrap. session.create.before reste le chemin des logins
    // ultérieurs et des créations hors transaction.
    user: {
      create: {
        // D-03 : une instance fermée sans SMTP ne peut pas vérifier d'email, le compte est créé vérifié.
        // La reprise D-06 (plan 01) couvre les comptes antérieurs à la phase.
        // Création par le retour SSO : le contexte est marqué pour que le hook de session ajoute l'adhésion (D3).
        before: async (user, context) => {
          if (ssoCallbackProviderId(context) !== null) markSsoUserCreation(context);
          return smtpConfigured ? undefined : { data: { ...user, emailVerified: true } };
        },
        // Un utilisateur SSO a déjà son adhésion au commit (écrite par le hook de session dans la transaction du
        // retour) : ensureUserOrganization la trouve et ne crée ni org personnelle ni rôle owner.
        after: async (user, context) => {
          const body = context?.body as { acceptTerms?: unknown } | undefined;
          // Versions relues dans l'env à chaque appel, pas figées à l'import.
          const { legalVersions } = resolveInstanceConfig(process.env);
          // L'acceptation d'abord et à part : si l'org échoue, la preuve existe quand même (RGPD-03).
          // Inversement, son échec ne doit pas bloquer l'org ni la consommation du code : on la journalise
          // (nom et code seulement, jamais le message) et on ne la relance PAS (Better Auth journaliserait
          // le message pg brut). Le signup aboutit ; le mail de vérification est déjà parti (envoyé dans
          // la transaction, avant ce hook) et un compte sans acceptation à la version courante est repris
          // par l'écran bloquant (plan 12, accès en attente des conditions).
          if (body?.acceptTerms === true) {
            try {
              await recordLegalAcceptance(authPool, user.id, legalVersions);
            } catch (err) {
              console.error("Nolvi : écriture de l'acceptation légale échouée", describeError(err));
            }
          }
          await ensureUserOrganization(authPool, {
            userId: user.id,
            name: user.name?.trim() || user.email,
          });
          // Le compte existe : le code d'installation du premier compte ne sert plus (D-02).
          consumeInstallCode();
        },
      },
    },
    // Injecte activeOrganizationId dans la session à sa création : 1ère org du membre (ordre createdAt).
    // C'est cet id que forOrg(session.activeOrganizationId) (Plan 03) filtre côté requêtes métier.
    // Compte sans adhésion (hook après signup en échec, T-04-23) : réparé ici, à la connexion suivante.
    // Connexion SSO (retour du fournisseur) : le hook tourne DANS la transaction du retour, sur la connexion de la
    // transaction (getCurrentAdapter), seule à voir l'utilisateur pas encore committé. La session s'ouvre sur l'organisation
    // du fournisseur (D2) ; une erreur ici annule tout le retour, aucun utilisateur ni session ne reste (Pitfall 7b).
    session: {
      create: {
        before: async (session, context) => {
          const ssoProviderId = ssoCallbackProviderId(context);
          if (ssoProviderId !== null && context) {
            const database = await getCurrentAdapter(context.context.adapter);
            const activeOrganizationId = await ssoSessionOrganization(database, {
              providerId: ssoProviderId,
              userId: session.userId,
              isNewUser: isSsoUserCreation(context),
            });
            return { data: { ...session, activeOrganizationId } };
          }
          const res = await authPool.query<{ organizationId: string }>(
            `SELECT "organizationId" FROM member WHERE "userId" = $1 ORDER BY "createdAt" ASC LIMIT 1`,
            [session.userId],
          );
          const organizationId = res.rows[0]?.organizationId ?? (await repairMissingOrganization(session.userId));
          return { data: { ...session, activeOrganizationId: organizationId } };
        },
      },
    },
  },
});

export type Auth = typeof auth;

// Ferme le pool pg de Better Auth (teardown déterministe en test/arrêt applicatif).
export async function closeAuthPool(): Promise<void> {
  await authPool.end();
}
