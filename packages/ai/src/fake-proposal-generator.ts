import type {
  GenerateProposalInput,
  GeneratedProposal,
  ProposalGenerator,
} from "./proposal-generator";

// FakeProposalGenerator — fixture déterministe de la frontière LLM (utilisée en e2e Plan 02).
//
// PARAMÉTRABLE PAR L'HISTORIQUE : sa sortie DÉPEND de `input.wonExamples.length`. C'est ce qui
// prouve la calibration bout-en-bout (AI-02) sans appeler Claude — une org AVEC historique gagné
// reçoit une proposition marquée « calibrée », une org SANS historique reçoit la version de base.
// La sortie par défaut est toujours valide : ≥1 bodySection, ≥1 quoteLine avec quantity/unitPrice
// NUMÉRIQUES (jamais de strings — elles alimentent QuoteLineInput numérique tel quel en 04-02).
// Contenu d'exemple anglais, servi quand `input.locale` vaut en (organisation anglophone, I18N-01).
const ENGLISH_SAMPLE = {
  calibratedHeading: "Scope (calibrated on the won history)",
  heading: "Scope",
  calibratedEffort: (count: number): string => `Estimate calibrated on ${count} won proposal(s).`,
  effort: "Standard estimate (no won history available).",
  defaultDescription: "Consulting services",
  calibratedScope: "Generated proposal (flywheel calibrated)",
  scope: "Generated proposal",
  deliverables: ["Deliverable A", "Deliverable B"],
  paragraph: "Deterministic generated proposal body (fake).",
  bullets: ["Key point 1", "Key point 2"],
};

export class FakeProposalGenerator implements ProposalGenerator {
  // Sortie fixe optionnelle : si fournie, elle est renvoyée telle quelle (override total).
  constructor(private readonly fixedOutput?: GeneratedProposal) {}

  async generate(input: GenerateProposalInput): Promise<GeneratedProposal> {
    if (this.fixedOutput) return this.fixedOutput;
    if (input.locale === "en") return this.generateEnglish(input);

    const calibrated = input.wonExamples.length > 0;
    const heading = calibrated
      ? "Périmètre (calibré sur l'historique gagné)"
      : "Périmètre";
    const effortNotes = calibrated
      ? `Estimation calibrée sur ${input.wonExamples.length} proposition(s) gagnée(s).`
      : "Estimation standard (aucun historique gagné disponible).";

    // Si la grille existe, on reprend le premier tarif comme ligne pour rester cohérent (PROP-05).
    const firstPricing = input.pricing[0];
    const unitPrice = firstPricing ? Number(firstPricing.unitPrice) : 1000;
    const description = firstPricing ? firstPricing.name : "Prestation de conseil";

    return {
      scope: calibrated
        ? "Proposition générée (calibrée flywheel)"
        : "Proposition générée",
      deliverables: ["Livrable A", "Livrable B"],
      effortNotes,
      bodySections: [
        {
          heading,
          paragraphs: ["Corps de proposition généré déterministe (fake)."],
          bullets: ["Point clé 1", "Point clé 2"],
        },
      ],
      quoteLines: [
        { description, quantity: 1, unitPrice },
      ],
    };
  }

  private generateEnglish(input: GenerateProposalInput): GeneratedProposal {
    const calibrated = input.wonExamples.length > 0;
    const firstPricing = input.pricing[0];
    return {
      scope: calibrated ? ENGLISH_SAMPLE.calibratedScope : ENGLISH_SAMPLE.scope,
      deliverables: ENGLISH_SAMPLE.deliverables,
      effortNotes: calibrated ? ENGLISH_SAMPLE.calibratedEffort(input.wonExamples.length) : ENGLISH_SAMPLE.effort,
      bodySections: [
        {
          heading: calibrated ? ENGLISH_SAMPLE.calibratedHeading : ENGLISH_SAMPLE.heading,
          paragraphs: [ENGLISH_SAMPLE.paragraph],
          bullets: ENGLISH_SAMPLE.bullets,
        },
      ],
      quoteLines: [
        {
          description: firstPricing ? firstPricing.name : ENGLISH_SAMPLE.defaultDescription,
          quantity: 1,
          unitPrice: firstPricing ? Number(firstPricing.unitPrice) : 1000,
        },
      ],
    };
  }
}
