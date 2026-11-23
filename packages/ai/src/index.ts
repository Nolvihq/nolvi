// @kessel/ai — point d'export public du domaine ai (moteur de propositions IA, Phase 4).
//
// Cœur PUR et testable : l'interface ProposalGenerator (frontière à faker) + son token DI, le fake
// déterministe, l'assemblage de prompt (buildPrompt), l'assemblage ProseMirror (sectionsToProseMirror),
// l'extracteur de texte (proseMirrorToText), le schéma d'outil Anthropic, les fournisseurs IA (providers/) et leur fabrique (ai-provider-config).

export * from "./proposal-generator";
export * from "./fake-proposal-generator";
export * from "./prompt";
export * from "./body-doc";
export * from "./body-text";
export * from "./proposal-tool-schema";
export * from "./generated-proposal";
export * from "./grid-match";
export * from "./generate-with-retry";
export * from "./providers/errors";
export * from "./providers/limits";
export * from "./providers/anthropic";
export * from "./providers/bedrock";
export * from "./providers/openai-compatible";
export * from "./ai-provider-config";
export * from "./ai-proposal.service";
