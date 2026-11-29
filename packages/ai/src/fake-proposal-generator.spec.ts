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

  it("rend un contenu d'exemple anglais valide quand la langue est en", async () => {
    const generator = new FakeProposalGenerator();

    const plain = await generator.generate({ brief: "b", pricing: [], wonExamples: [], locale: "en" });
    const calibrated = await generator.generate({
      brief: "b",
      pricing: [{ name: "Design day", unitPrice: "650" }],
      wonExamples: [{ bodyText: "body", lines: [] }],
      locale: "en",
    });

    expect(parseGeneratedProposal(plain)).toEqual(plain);
    expect(plain).toMatchObject({ scope: "Generated proposal", deliverables: ["Deliverable A", "Deliverable B"] });
    expect(plain.effortNotes).toBe("Standard estimate (no won history available).");
    expect(plain.quoteLines[0]).toMatchObject({ description: "Consulting services", unitPrice: 1000 });
    expect(parseGeneratedProposal(calibrated)).toEqual(calibrated);
    expect(calibrated.effortNotes).toBe("Estimate calibrated on 1 won proposal(s).");
    expect(calibrated.quoteLines[0]).toMatchObject({ description: "Design day", unitPrice: 650 });
  });

  it("garde le français sans langue ou avec fr", async () => {
    const without = await new FakeProposalGenerator().generate({ brief: "b", pricing: [], wonExamples: [] });
    const french = await new FakeProposalGenerator().generate({ brief: "b", pricing: [], wonExamples: [], locale: "fr" });

    expect(french).toEqual(without);
    expect(without.scope).toBe("Proposition générée");
  });
});
