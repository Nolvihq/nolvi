import Joi from "joi";
import { AI_PROVIDER_KINDS, missingAiProviderVars } from "@kessel/shared";

// Sous-traitants déclarés pour la politique de confidentialité : nom, pays, rôle, tous facultatifs.
const PROCESSOR_MAX_LENGTH = 200;
// « anthropic, bedrock ou openai-compatible », tiré de la liste des types pour ne pas dériver.
const AI_PROVIDER_VALUES_LABEL = `${AI_PROVIDER_KINDS.slice(0, -1).join(", ")} ou ${AI_PROVIDER_KINDS[AI_PROVIDER_KINDS.length - 1]}`;
const processorField = Joi.string().empty("").max(PROCESSOR_MAX_LENGTH).optional();

// Validation des variables d'environnement au boot (Pitfall 3/4). ConfigModule.forRoot l'exécute à
// l'instanciation d'AppModule -> erreur AVANT app.listen() si STRIPE_SECRET_KEY absent (T-1-env).
// allowUnknown laissé par défaut : on ne valide QUE ce qui nous concerne, sans bloquer les autres env.
export const envValidationSchema = Joi.object({
  DATABASE_URL: Joi.string().required(),
  BETTER_AUTH_SECRET: Joi.string().min(32).required().messages({
    "any.required": "BETTER_AUTH_SECRET is required — set it in your .env (>= 32 chars). Sans lui, les sessions Better Auth ne sont pas signées de façon sûre.",
    "string.min": "BETTER_AUTH_SECRET must be at least 32 characters",
  }),
  // PROD-02 : variables optionnelles ; `.empty("")` traite une valeur vide (`${VAR:-}` de compose, `VAR=` de
  // .env.example) comme absente, pour qu'une instance mise à jour démarre.
  PAYMENT_LINK_SECRET: Joi.string().empty("").min(32).optional().messages({
    "string.min": "PAYMENT_LINK_SECRET doit faire au moins 32 caractères",
  }),
  PAYMENT_LINK_KID: Joi.string()
    .empty("")
    .pattern(/^[A-Za-z0-9_-]{1,32}$/)
    .invalid("legacy")
    .default("v1")
    .messages({
      "string.pattern.base": "PAYMENT_LINK_KID doit contenir 1 à 32 caractères alphanumériques, _ ou -",
      "any.invalid": "PAYMENT_LINK_KID ne peut pas valoir legacy (réservé)",
    }),
  PAYMENT_LINK_SECRET_PREVIOUS: Joi.string()
    .empty("")
    .pattern(/^[A-Za-z0-9_-]{1,32}:.{32,}(,[A-Za-z0-9_-]{1,32}:.{32,})*$/)
    .optional()
    .messages({
      "string.pattern.base":
        "PAYMENT_LINK_SECRET_PREVIOUS doit suivre le format kid:secret,kid:secret (secrets de 32 caractères minimum)",
    }),
  // PROD-06 : SMTP optionnel (D-07). Vide = absent -> mode console. MAIL_FROM requis seulement si SMTP_HOST non vide.
  SMTP_HOST: Joi.string().empty("").hostname().optional(),
  SMTP_PORT: Joi.number().empty("").port().default(587),
  SMTP_SECURE: Joi.boolean().empty("").truthy("true").falsy("false").default(false),
  SMTP_USER: Joi.string().empty("").optional(),
  SMTP_PASSWORD: Joi.string().empty("").optional(),
  MAIL_FROM: Joi.string()
    .empty("")
    .email()
    .when("SMTP_HOST", { is: Joi.exist(), then: Joi.required(), otherwise: Joi.optional() })
    .messages({ "any.required": "MAIL_FROM est requis quand SMTP_HOST est défini" }),
  STRIPE_SECRET_KEY: Joi.string().required().messages({
    "any.required": "STRIPE_SECRET_KEY is required — set it in your .env",
    "string.empty": "STRIPE_SECRET_KEY cannot be empty",
  }),
  // `.empty("")` : le compose transmet `${STRIPE_WEBHOOK_SECRET:-}` ; stripe.controller traite "" comme absent (400).
  STRIPE_WEBHOOK_SECRET: Joi.string().empty("").optional(),
  PORTAL_JWT_SECRET: Joi.string().min(32).required().messages({
    "any.required": "PORTAL_JWT_SECRET is required — set it in your .env (>= 32 chars)",
    "string.min": "PORTAL_JWT_SECRET must be at least 32 characters",
  }),
  PORTAL_APP_URL: Joi.string().uri().default("http://localhost:5174"),
  WEBHOOK_ENCRYPTION_KEY: Joi.string().length(64).required().messages({
    "any.required": "WEBHOOK_ENCRYPTION_KEY is required — 64 hex chars (32 bytes)",
    "string.length": "WEBHOOK_ENCRYPTION_KEY must be exactly 64 hex characters",
  }),
  // v1.3 phase 6 : trousseau de chiffrement des identifiants de plateforme agréée, `kid:<64 hex>,kid:<64 hex>`
  // (la première entrée est la clé courante). Facultatif : vide = absent, la connexion répond alors NOT_CONFIGURED.
  EINVOICE_CREDENTIALS_KEYS: Joi.string()
    .empty("")
    .pattern(/^[A-Za-z0-9_-]{1,32}:[0-9a-fA-F]{64}(,[A-Za-z0-9_-]{1,32}:[0-9a-fA-F]{64})*$/)
    .optional()
    .messages({
      "string.pattern.base":
        "EINVOICE_CREDENTIALS_KEYS doit suivre le format kid:<64 caractères hexadécimaux>,kid:<64 caractères hexadécimaux>",
    }),
  API_RATE_LIMIT_PER_MIN: Joi.number().integer().min(1).default(100),
  // v1.3 phase 4 : mode d'inscription (D-01) et versions des textes légaux. Vide = valeur par défaut.
  SIGNUP_MODE: Joi.string().empty("").valid("closed", "open").default("closed").messages({
    "any.only": "SIGNUP_MODE doit valoir closed ou open",
  }),
  LEGAL_TERMS_VERSION: Joi.string()
    .empty("")
    .pattern(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .messages({ "string.pattern.base": "LEGAL_TERMS_VERSION doit suivre le format AAAA-MM-JJ" }),
  LEGAL_PRIVACY_VERSION: Joi.string()
    .empty("")
    .pattern(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .messages({ "string.pattern.base": "LEGAL_PRIVACY_VERSION doit suivre le format AAAA-MM-JJ" }),
  CAPTCHA_ENABLED: Joi.boolean().empty("").truthy("true").falsy("false").default(false),
  QUOTA_AI_PER_MONTH: Joi.number().empty("").integer().min(0).optional(),
  QUOTA_PDF_PER_MONTH: Joi.number().empty("").integer().min(0).optional(),
  LEGAL_TERMS_FILE: Joi.string().empty("").optional(),
  LEGAL_PRIVACY_FILE: Joi.string().empty("").optional(),
  EXPORT_TTL_DAYS: Joi.number().empty("").integer().min(1).max(30).default(7),
  PROCESSOR_HOSTING_NAME: processorField,
  PROCESSOR_HOSTING_COUNTRY: processorField,
  PROCESSOR_HOSTING_ROLE: processorField,
  PROCESSOR_SMTP_NAME: processorField,
  PROCESSOR_SMTP_COUNTRY: processorField,
  PROCESSOR_SMTP_ROLE: processorField,
  PROCESSOR_STRIPE_NAME: processorField,
  PROCESSOR_STRIPE_COUNTRY: processorField,
  PROCESSOR_STRIPE_ROLE: processorField,
  PROCESSOR_AI_NAME: processorField,
  PROCESSOR_AI_COUNTRY: processorField,
  PROCESSOR_AI_REGION: processorField,
  PROCESSOR_AI_ROLE: processorField,
  // IA (D-12, D-13) : aucun fournisseur ni modèle par défaut. AI_PROVIDER vide = IA désactivée ; renseigné, ses
  // variables requises sont contrôlées par la règle racine ci-dessous (missingAiProviderVars). Les espaces sont
  // retirés avant le test du vide : même tolérance que startup-guard.ts et readAiProviderConfig (05 IN-01).
  AI_PROVIDER: Joi.string()
    .trim()
    .empty("")
    .valid(...AI_PROVIDER_KINDS)
    .optional()
    .messages({
      "any.only": `AI_PROVIDER doit valoir ${AI_PROVIDER_VALUES_LABEL} (reçu : {#value}).`,
    }),
  ANTHROPIC_API_KEY: Joi.string().empty("").optional(),
  KESSEL_AI_MODEL: Joi.string().empty("").optional(),
  AI_BASE_URL: Joi.string().empty("").uri().optional(),
  AI_API_KEY: Joi.string().empty("").optional(),
  AI_AWS_REGION: Joi.string().empty("").optional(),
  APP_ORIGIN: Joi.string().empty("").uri().optional(),
  // Redirections OAuth supplémentaires acceptées à l'enregistrement dynamique (MCP-04) : URI exactes séparées par des
  // virgules. La valeur reste une chaîne, packages/auth la découpe à chaque requête.
  MCP_OAUTH_REDIRECT_URIS: Joi.string()
    .empty("")
    .custom((value: string, helpers) => {
      const invalid = value
        .split(",")
        .map((uri) => uri.trim())
        .filter((uri) => uri !== "")
        .find((uri) => Joi.string().uri().validate(uri).error !== undefined);
      return invalid === undefined ? value : helpers.message({ custom: `MCP_OAUTH_REDIRECT_URIS : "${invalid}" n'est pas une URI.` });
    })
    .optional(),
})
  .unknown(true)
  .custom((value: Record<string, string | undefined>, helpers) => {
    const missing = missingAiProviderVars(value);
    if (missing.length === 0) return value;
    // Que des noms de variables et la valeur d'AI_PROVIDER (non secrète) : jamais une clé (T-05-13).
    return helpers.message({
      custom: `Configuration IA incomplète : AI_PROVIDER=${value.AI_PROVIDER} exige ${missing.join(", ")}. Renseignez-les, ou videz AI_PROVIDER pour désactiver l'IA.`,
    });
  });
