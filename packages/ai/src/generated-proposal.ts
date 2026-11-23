import { z } from "zod";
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
        quantity: z.number().positive(),
        unitPrice: z.number().nonnegative(),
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

const CODE_FENCE_PATTERN = /```[a-zA-Z0-9_-]*/g;

// Retire les clôtures markdown, la prose avant le premier `{` et après le dernier `}`.
export function stripCodeFence(text: string): string {
  const withoutFences = text.replace(CODE_FENCE_PATTERN, "");
  const start = withoutFences.indexOf("{");
  const end = withoutFences.lastIndexOf("}");
  if (start === -1 || end < start) return withoutFences.trim();
  return withoutFences.slice(start, end + 1);
}

export function parseGeneratedProposal(raw: unknown): GeneratedProposal {
  let candidate: unknown = raw;
  if (typeof raw === "string") {
    try {
      candidate = JSON.parse(stripCodeFence(raw));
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
