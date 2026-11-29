// Reprise du flux d'autorisation OAuth après connexion (MCP-04, UI-SPEC S2, D-01).
//
// Le serveur d'autorisation (@better-auth/oauth-provider 1.6.18) redirige un utilisateur sans session vers
// /login?<paramètres de la demande>&exp=…&ba_iat=…&ba_param=<nom>…&sig=…. `ba_param` est répété, une fois par
// nom de paramètre signé ; `sig` signe la requête pour la page de consentement. Le web de Kessel n'utilise pas le
// client better-auth, donc la connexion ne rejoue pas l'autorisation d'elle-même : on rappelle l'endpoint
// d'autorisation avec les seuls paramètres signés, puis le serveur redirige vers /consent avec une requête neuve.

const SIGNATURE_PARAM = "sig";
const SIGNED_NAMES_PARAM = "ba_param";
const CLIENT_ID_PARAM = "client_id";
const PROMPT_PARAM = "prompt";
const AUTHORIZE_PATH = "/api/auth/oauth2/authorize";
// Paramètres de service du serveur d'autorisation : ils ne font pas partie de la demande à rejouer.
const SERVICE_PARAMS: ReadonlySet<string> = new Set([SIGNATURE_PARAM, SIGNED_NAMES_PARAM, "exp", "ba_iat", "ba_pl"]);
// Une invite de connexion rejouée renverrait à /login en boucle : la connexion vient d'avoir lieu.
const LOGIN_PROMPTS: ReadonlySet<string> = new Set(["login", "create"]);

/** Vrai si /login a été ouverte par le serveur d'autorisation (requête signée jointe). */
export function hasOAuthQuery(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.has(SIGNATURE_PARAM) && params.has(SIGNED_NAMES_PARAM) && params.has(CLIENT_ID_PARAM);
}

/** URL relative (même origine) de l'autorisation à rappeler après connexion, ou null sans requête signée. */
export function resumeOAuthUrl(search: string): string | null {
  if (!hasOAuthQuery(search)) return null;
  const source = new URLSearchParams(search);
  const signedNames = new Set(source.getAll(SIGNED_NAMES_PARAM));
  const resumed = new URLSearchParams();
  for (const [name, value] of source.entries()) {
    if (signedNames.has(name) && !SERVICE_PARAMS.has(name)) resumed.append(name, value);
  }
  const prompts = (resumed.get(PROMPT_PARAM) ?? "").split(" ").filter((prompt) => prompt !== "" && !LOGIN_PROMPTS.has(prompt));
  if (prompts.length > 0) resumed.set(PROMPT_PARAM, prompts.join(" "));
  else resumed.delete(PROMPT_PARAM);
  return `${AUTHORIZE_PATH}?${resumed.toString()}`;
}
