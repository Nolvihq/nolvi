// Origines de confiance (anti-CSRF Better Auth), en plus de l'origine de BETTER_AUTH_URL qui l'est toujours.
// Hors production, le web (Vite) tourne sur :5173 et le portail sur :5174 : leur Origin diffère de
// BETTER_AUTH_URL, sans les déclarer signup et login renvoient 403 "Invalid origin". En production Caddy sert
// web et /api en same-origin : aucune origine à ajouter, donc aucune origine localhost de confiance par défaut.
// BETTER_AUTH_TRUSTED_ORIGINS (CSV) reste prioritaire dans les deux cas.
const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";

export function resolveTrustedOrigins(env: Record<string, string | undefined>): string[] {
  const fallback = env.NODE_ENV === "production" ? "" : DEV_TRUSTED_ORIGINS;
  return (env.BETTER_AUTH_TRUSTED_ORIGINS ?? fallback)
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}
