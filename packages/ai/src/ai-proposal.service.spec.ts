import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GeneratedProposal, ProposalGenerator } from "./proposal-generator";

// @nolvi/db et @nolvi/proposals ne sont pas résolus par la config vitest du package (aucune base ici) :
// la lecture de la grille et du récit gagné et la persistance sont remplacées par des doubles, seule la
// frontière que cette spec éprouve (ce que le service écrit) reste réelle.
const createProposal = vi.fn();

vi.mock("@nolvi/db", () => ({
  forOrg: () => ({
    pricingItem: { findMany: async () => [] },
    proposal: { findMany: async () => [] },
  }),
}));
vi.mock("@nolvi/proposals", () => ({
  ProposalsService: class ProposalsService {},
}));

const ZERO_WIDTH_SPACE = "\u200B";
const LINE_SEPARATOR = "\u2028";
const HANGUL_FILLER = "\u3164";
const INVISIBLE = [ZERO_WIDTH_SPACE, LINE_SEPARATOR, HANGUL_FILLER];

function generatorReturning(output: GeneratedProposal): ProposalGenerator {
  return { generate: async () => output };
}

// Le module du service (et ses dépendances) se charge une fois ici, hors du délai de 5 s d'un test : sur une
// machine chargée, ce premier chargement à froid dépassait ce délai et faisait échouer le premier test.
const IMPORT_TIMEOUT_MS = 60_000;
let AiProposalService: typeof import("./ai-proposal.service").AiProposalService;

beforeAll(async () => {
  ({ AiProposalService } = await import("./ai-proposal.service"));
}, IMPORT_TIMEOUT_MS);

function serviceFor(output: GeneratedProposal) {
  return new AiProposalService(generatorReturning(output), { createProposal } as never);
}

function hostileOutput(): GeneratedProposal {
  return {
    scope: `Refonte${ZERO_WIDTH_SPACE} du site${LINE_SEPARATOR} web${HANGUL_FILLER}`,
    deliverables: [],
    effortNotes: "",
    bodySections: [
      {
        heading: `Péri${ZERO_WIDTH_SPACE}mètre`,
        paragraphs: [`Texte${LINE_SEPARATOR} caché`],
        bullets: [`Point${HANGUL_FILLER} clé`],
      },
    ],
    quoteLines: [{ description: `Journée${ZERO_WIDTH_SPACE} de conception`, quantity: 2, unitPrice: 650 }],
  };
}

describe("AiProposalService.generateForDeal : assainissement à l'écriture (07.1-19 R2)", () => {
  beforeEach(() => {
    createProposal.mockReset();
    createProposal.mockResolvedValue({ id: "p1" });
  });

  it("persiste un titre sans caractère invisible quand le scope du modèle en contient", async () => {
    const service = serviceFor(hostileOutput());

    await service.generateForDeal("org-1", "deal-1", "brief");

    const written = createProposal.mock.calls[0]?.[1] as { title: string };
    expect(written.title).toBe("Refonte du site web");
    for (const char of INVISIBLE) expect(written.title).not.toContain(char);
  });

  it("persiste un corps et des lignes sans caractère invisible", async () => {
    const service = serviceFor(hostileOutput());

    await service.generateForDeal("org-1", "deal-1", "brief");

    const written = createProposal.mock.calls[0]?.[1] as { bodyJson: unknown; lines: { description: string }[] };
    const serialized = JSON.stringify(written.bodyJson) + JSON.stringify(written.lines);
    for (const char of INVISIBLE) expect(serialized).not.toContain(char);
    expect(written.lines[0]?.description).toBe("Journée de conception");
  });

  it("garde le titre borné à 200 caractères", async () => {
    const service = serviceFor({ ...hostileOutput(), scope: "x".repeat(500) });

    await service.generateForDeal("org-1", "deal-1", "brief");

    expect((createProposal.mock.calls[0]?.[1] as { title: string }).title).toHaveLength(200);
  });
});
