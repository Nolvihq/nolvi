// @nolvi/shared — DTO partagés, types, utils communs (frontière posée, aucune feature en Phase 1).
export const SHARED_MODULE = { name: "shared" } as const;

// Contrats CRM (Phase 2) : DealStatus + input/dto shapes, framework-free, dépendables par api et web.
export * from "./contracts/crm";

// Contrats propositions & tarifs (Phase 3) : ProposalDto/QuoteLineDto/PricingItemDto/TemplateDto + inputs.
export * from "./contracts/proposals";

// Liste d'extensions Tiptap PARTAGÉE éditeur(web)/generateHTML(serveur) — framework-agnostique (React-free).
export * from "./tiptap-extensions";

// Contrat de génération IA (Phase 4) : forme de la requête web (brief/dealId), framework-free.
export * from "./contracts/ai";

// Contrats de la boucle de données flywheel (Phase 6, AI-01) : OutcomeKind + ProposalOutcomeContext
// (snapshot non-PII) + ProposalOutcomeDto, framework-free.
export * from "./contracts/outcomes";

// Helpers monétaires partagés (Phase 1) : toCents/fromCents via decimal.js, zéro dérive float.
export * from "./money";

// Helper TVA partagé (Phase 1) : computeVat ROUND_HALF_UP par groupe — socle TVA UE Phase 7.
export * from "./vat";

// Contrats module Project (Phase 2) : ProjectStatus + BudgetSnapshot/ProjectDto/TaskDto + inputs,
// framework-free, dépendables par api ET web (FOUND-05).
export * from "./contracts/projects";

// Helper budget figé (PROJ-02, FOUND-05) : snapshot JSONB immuable calculé à la signature.
// Déplacé depuis @nolvi/projects pour casser le cycle projects↔proposals.
export * from "./budget-snapshot";

// Branding partagé (PORT-07) : OrgBrandingDto + validation couleur hex + couleur par défaut,
// framework-free, source de vérité unique front/back (api, web, portal).
export * from "./branding";

// Contrats module time-tracking (FX-04) : validation SIREN/SIRET (Luhn + exception La Poste),
// TypeScript pur, source de vérité unique front/back.
export * from "./contracts/timetrack";

// Contrats moteur de facturation (Phase 2 v1.2, INV-*) : enums InvoiceStatus/Source/Series/DocType +
// InvoiceLineInput/CreateInvoiceInput/InvoiceLineDto/InvoiceDto, TypeScript pur (anti-drift front/back).
export * from "./contracts/invoicing";

// Contrats rentabilité (Phase 4 v1.2, PROFIT-*)
export * from "./contracts/profitability";

// Date de remise à zéro d'un quota (05 IN-06) : un seul format pour l'API, le MCP et le web.
export * from "./reset-date";

// Contrats timer + grille hebdomadaire (Phase 5 v1.2, TIME-02/05)
export * from "./contracts/time-grid";
export * from "./contracts/timer";

// Identité légale requise à l'émission (Phase 6 v1.2, INVUI-04, D-08/D-09)
export * from "./contracts/legal-identity";

// Déduction d'acomptes/soldes v1.1 sur la facture de budget (Phase 7 v1.2, D-11) : fonction pure.
export * from "./deposit-deduction";

// Facture d'acompte (Phase 3 v1.3, D-23) : encaissé -> lignes par taux, TTC le plus proche, écart tracé.
export * from "./deposit-invoice";

// Reprise des acomptes sur la facture de solde (Phase 3 v1.3, D-07/D-09/D-18) : reste par taux, lignes, libellés.
export * from "./deposit-reprise";

// Libellés de lignes générés (acompte, reprise) en fr ou en selon la langue de l'organisation (I18N-01).
export * from "./deposit-labels.i18n";

// v1.3 Phase 4 — config d'instance pure (mode, quotas, périodes de Paris, code d'installation) et contrat d'API
// d'inscription, d'onboarding et de RGPD, source de vérité unique api/web.
export * from "./contracts/instance-config";
export * from "./contracts/account";

// v1.3 Phase 5 — contrat du pilotage par assistant IA (DTO MCP, scopes, codes d'erreur).
export * from "./contracts/mcp";

// v1.3 Phase 5 — liste publique des modèles testés et statut d'un couple (fournisseur, modèle) (D-14).
export * from "./contracts/validated-models";

// v1.3 Phase 5 — assainissement des textes de tiers (zero-width, bidi, tags Unicode, contrôles), partagé api/ai/web.
export * from "./untrusted-text";

// v1.3 Phase 6 — contrat de la transmission à la plateforme agréée (connexion PA, statuts, historique).
export * from "./contracts/einvoicing";

// Version du produit, source unique de la version annoncée par le serveur MCP (05 IN-06).
export * from "./version";

// v1.4 Phase 2 : contrat du remboursement sur avoir (statuts, canaux, codes d'échec bornés).
export * from "./contracts/refund";

// v1.4 Phase 02.2 : contrat de la connexion unique OIDC (identifiant de fournisseur, domaines, rôles de création à la volée, DTO).
export * from "./contracts/sso";

// v1.4 Phase 5 : contrat du rapprochement bancaire (limites, statuts, DTO des relevés et des crédits).
export * from "./contracts/banking";
