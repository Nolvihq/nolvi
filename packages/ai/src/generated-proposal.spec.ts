import { describe, expect, it } from "vitest";
import { QUOTE_LINE_MAX_AMOUNT } from "@kessel/shared";
import {
  MalformedModelOutputError,
  generatedProposalSchema,
  parseGeneratedProposal,
  stripCodeFence,
} from "./generated-proposal";

const VALID = {
  scope: "Refonte du site",
  deliverables: ["Maquettes"],
  effortNotes: "10 jours",
  bodySections: [{ heading: "Périmètre", paragraphs: ["Texte"], bullets: ["Point"] }],
  quoteLines: [{ description: "Journée de conception", quantity: 2, unitPrice: 650 }],
};

function failureOf(raw: unknown): MalformedModelOutputError {
  try {
    parseGeneratedProposal(raw);
  } catch (error) {
    if (error instanceof MalformedModelOutputError) return error;
    throw error;
  }
  throw new Error("parseGeneratedProposal aurait dû lever");
}

describe("parseGeneratedProposal : sorties acceptées", () => {
  it("accepte un objet valide", () => {
    expect(parseGeneratedProposal(VALID)).toEqual(VALID);
  });

  it("accepte un JSON texte brut", () => {
    expect(parseGeneratedProposal(JSON.stringify(VALID))).toEqual(VALID);
  });

  it("accepte un JSON dans une clôture ```json", () => {
    const raw = "```json\n" + JSON.stringify(VALID, null, 2) + "\n```";

    expect(parseGeneratedProposal(raw)).toEqual(VALID);
  });

  it("accepte une prose avant et après le JSON", () => {
    const raw = `Voici la proposition demandée :\n${JSON.stringify(VALID)}\nBonne journée.`;

    expect(parseGeneratedProposal(raw)).toEqual(VALID);
  });

  it("garde intacte une clôture ``` écrite dans une valeur de chaîne (WR-02)", () => {
    const fenced = "```python\nprint(1)\n```";
    const withCode = { ...VALID, bodySections: [{ heading: "Exemple", paragraphs: [fenced], bullets: [] }] };
    const raw = "```json\n" + JSON.stringify(withCode) + "\n```";

    expect(parseGeneratedProposal(raw).bodySections[0].paragraphs).toEqual([fenced]);
    expect(parseGeneratedProposal(JSON.stringify(withCode)).bodySections[0].paragraphs).toEqual([fenced]);
  });

  it("retire les clés inconnues", () => {
    const parsed = parseGeneratedProposal({ ...VALID, status: "SENT", orgId: "autre-org" });

    expect(parsed).toEqual(VALID);
  });
});

describe("parseGeneratedProposal : sorties refusées", () => {
  it.each([
    ["JSON tronqué", '{"scope": "Refonte", "quoteLines": [{"descr'],
    ["chaîne vide", ""],
    ["réponse texte seule", "Je ne peux pas faire cela."],
  ])("refuse %s avec le code invalid_json", (_label, raw) => {
    expect(failureOf(raw).issues).toEqual([{ path: "", code: "invalid_json" }]);
  });

  it("refuse null", () => {
    expect(failureOf(null)).toBeInstanceOf(MalformedModelOutputError);
  });

  it("refuse quoteLines vide", () => {
    const failure = failureOf({ ...VALID, quoteLines: [] });

    expect(failure.issues).toEqual([{ path: "quoteLines", code: "too_small" }]);
  });

  it("refuse une quantité nulle", () => {
    const failure = failureOf({ ...VALID, quoteLines: [{ description: "x", quantity: 0, unitPrice: 10 }] });

    expect(failure.issues).toEqual([{ path: "quoteLines.0.quantity", code: "too_small" }]);
  });

  it("refuse un prix négatif", () => {
    const failure = failureOf({ ...VALID, quoteLines: [{ description: "x", quantity: 1, unitPrice: -1 }] });

    expect(failure.issues).toEqual([{ path: "quoteLines.0.unitPrice", code: "too_small" }]);
  });

  it("refuse une quantité ou un prix au-delà de Decimal(12,2) comme une sortie mal formée (WR-04)", () => {
    const tooBig = QUOTE_LINE_MAX_AMOUNT + 1;

    expect(failureOf({ ...VALID, quoteLines: [{ description: "x", quantity: 1e12, unitPrice: 10 }] }).issues).toEqual([
      { path: "quoteLines.0.quantity", code: "too_big" },
    ]);
    expect(failureOf({ ...VALID, quoteLines: [{ description: "x", quantity: 1, unitPrice: tooBig }] }).issues).toEqual([
      { path: "quoteLines.0.unitPrice", code: "too_big" },
    ]);
  });

  it("accepte le plafond Decimal(12,2) exact (WR-04)", () => {
    const lines = [{ description: "x", quantity: QUOTE_LINE_MAX_AMOUNT, unitPrice: QUOTE_LINE_MAX_AMOUNT }];

    expect(parseGeneratedProposal({ ...VALID, quoteLines: lines }).quoteLines).toEqual(lines);
  });

  it("refuse un scope blanc", () => {
    const failure = failureOf({ ...VALID, scope: "   " });

    expect(failure.issues).toEqual([{ path: "scope", code: "too_small" }]);
  });

  it("n'expose que des chemins et des codes, jamais la valeur fautive", () => {
    const secret = "VALEUR-CONFIDENTIELLE-9911";
    const failure = failureOf({ ...VALID, scope: 42, quoteLines: [{ description: secret, quantity: "beaucoup" }] });

    expect(failure.message).toBe("Le modèle n'a pas rendu une proposition exploitable.");
    for (const issue of failure.issues) {
      expect(Object.keys(issue).sort()).toEqual(["code", "path"]);
    }
    expect(JSON.stringify(failure.issues)).not.toContain(secret);
    expect(failure.message).not.toContain(secret);
  });
});

describe("stripCodeFence", () => {
  it("retire les clôtures et la prose autour du premier { et du dernier }", () => {
    expect(stripCodeFence("Voici :\n```json\n{\"a\": 1}\n```\nFin")).toBe('{"a": 1}');
  });

  it("ne touche pas aux ``` à l'intérieur de l'objet JSON (WR-02)", () => {
    expect(stripCodeFence('```json\n{"a": "```python x```"}\n```')).toBe('{"a": "```python x```"}');
  });

  it("renvoie le texte rogné quand il n'y a aucune accolade", () => {
    expect(stripCodeFence("  rien  ")).toBe("rien");
  });
});

describe("generatedProposalSchema", () => {
  it("expose les cinq clés attendues", () => {
    expect(Object.keys(generatedProposalSchema.shape).sort()).toEqual([
      "bodySections",
      "deliverables",
      "effortNotes",
      "quoteLines",
      "scope",
    ]);
  });
});
