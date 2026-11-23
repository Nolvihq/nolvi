import { describe, expect, it } from "vitest";
import { FakeProposalGenerator } from "./fake-proposal-generator";
import { parseGeneratedProposal } from "./generated-proposal";

describe("FakeProposalGenerator", () => {
  it("rend par défaut une sortie qui passe parseGeneratedProposal", async () => {
    const output = await new FakeProposalGenerator().generate({ brief: "b", pricing: [], wonExamples: [] });

    expect(parseGeneratedProposal(output)).toEqual(output);
  });

  it("reste valide avec une grille et un historique gagné", async () => {
    const output = await new FakeProposalGenerator().generate({
      brief: "b",
      pricing: [{ name: "Journée de conception", unitPrice: "650" }],
      wonExamples: [{ bodyText: "corps", lines: [] }],
    });

    expect(parseGeneratedProposal(output)).toEqual(output);
    expect(output.quoteLines[0]).toMatchObject({ description: "Journée de conception", unitPrice: 650 });
  });
});
