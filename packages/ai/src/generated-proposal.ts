import { z } from "zod";
import { QUOTE_LINE_MAX_AMOUNT } from "@kessel/shared";
import type { GeneratedProposal } from "./proposal-generator";

// generated-proposal.ts : l'UNIQUE validateur de sortie de modèle, indépendant du fournisseur (D-16).
//
// Toute sortie (objet d'un bloc tool_use, JSON texte avec ou sans clôture markdown) passe par
// `parseGeneratedProposal` avant de sortir de @kessel/ai. Les clés inconnues (status, orgId...) sont
// retirées par zod : seul `GeneratedProposal` franchit la frontière (T-05-07).
//
// Confidentialité (T-05-09) : l'erreur ne porte que des chemins et des codes zod, jamais une valeur
// fautive, le brief ou le corps de la réponse du fournisseur.

export const generatedProposalSchema = z.object({
  scope: z.string().trim().min(1),
  deliverables: z.array(z.string()),
  effortNotes: z.string(),
  bodySections: z.array(
    z.object({
      heading: z.string(),
      paragraphs: z.array(z.string()),
      bullets: z.array(z.string()),
    }),
  ),
  quoteLines: z
    .array(
      z.object({
        description: z.string().trim().min(1),
        quantity: z.number().positive().max(QUOTE_LINE_MAX_AMOUNT),
        unitPrice: z.number().nonnegative().max(QUOTE_LINE_MAX_AMOUNT),
      }),
    )
    .min(1),
}) satisfies z.ZodType<GeneratedProposal>;

export interface MalformedOutputIssue {
  path: string;
  code: string;
}

const MALFORMED_MESSAGE = "Le modèle n'a pas rendu une proposition exploitable.";

export class MalformedModelOutputError extends Error {
  readonly issues: MalformedOutputIssue[];

  constructor(issues: MalformedOutputIssue[]) {
    super(MALFORMED_MESSAGE);
    this.name = "MalformedModelOutputError";
    this.issues = issues;
  }
}

// Isole l'objet JSON entre le premier `{` et le dernier `}` : clôtures markdown et prose autour tombent d'elles-mêmes.
// Aucun retrait global de ``` : une clôture écrite DANS une valeur de chaîne (exemple de code dans un paragraphe)
// doit rester intacte, sinon le contenu serait corrompu sans erreur.
export function stripCodeFence(text: string): string {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) return text.trim();
  return text.slice(start, end + 1);
}

// JSON pur d'abord (cas nominal, insensible à un `{` dans une prose éventuelle), extraction seulement en repli.
function parseModelText(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return JSON.parse(stripCodeFence(raw));
  }
}

export function parseGeneratedProposal(raw: unknown): GeneratedProposal {
  let candidate: unknown = raw;
  if (typeof raw === "string") {
    try {
      candidate = parseModelText(raw);
    } catch {
      throw new MalformedModelOutputError([{ path: "", code: "invalid_json" }]);
    }
  }
  const result = generatedProposalSchema.safeParse(candidate);
  if (!result.success) {
    throw new MalformedModelOutputError(
      result.error.issues.map((issue) => ({ path: issue.path.join("."), code: issue.code })),
    );
  }
  return result.data;
}
