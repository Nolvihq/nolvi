import { z } from "zod";

// Schémas zod des réponses SUPER PDP réellement utilisées. La PA est un tiers non fiable : chaque corps passe par
// un de ces schémas avant usage. zod retire les clés inconnues (pas de passthrough) : seul ce qui est déclaré ici
// peut être persisté. Le champ `message` de http_ko est volontairement ABSENT : la PA interdit de l'exploiter
// et il peut contenir des données (Pitfall 7).

// Identifiant PA entier (bigint côté PA) : on borne à l'entier sûr de JS.
export const paId = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

// Les codes sont des enums côté PA mais des chaînes bornées ici : une valeur future ne doit pas casser la lecture
// (elle devient un événement OTHER).
const statusCode = z.string().min(1).max(64);

// Date ISO attendue ; une valeur illisible fait échouer la lecture entière plutôt que d'enregistrer une date fausse.
const isoDate = z
  .string()
  .max(64)
  .refine((value) => !Number.isNaN(Date.parse(value)), "date illisible");

export const tokenResponse = z.object({
  access_token: z.string().min(1).max(8192),
  expires_in: z.number().positive().finite().optional(),
});

export const company = z.object({
  env: z.enum(["sandbox", "production"]),
  number: z.string().max(64),
  number_scheme: z.string().max(64),
});

export const eventDetail = z.object({
  reason: z.string().optional(),
});

export const paEventSchema = z.object({
  id: paId,
  invoice_id: paId,
  status_code: statusCode,
  status_text: z.string().optional(),
  created_at: isoDate,
  data: z.object({ reason: z.string().optional() }).optional(),
  details: z.array(eventDetail).max(100).optional(),
});

export const invoice = z.object({
  id: paId,
  events: z.array(paEventSchema).max(1000).optional(),
});

export const invoiceOverviewList = z.object({
  data: z
    .array(
      z.object({
        id: paId,
        external_id: z.string().max(64).optional(),
        created_at: isoDate,
      }),
    )
    .max(1000),
  has_before: z.boolean(),
  has_after: z.boolean(),
});

// Enveloppe seule : chaque élément est validé à part par l'adaptateur (un événement illisible ne bloque pas la page).
export const eventListEnvelope = z.object({
  data: z.array(z.unknown()).max(1000),
  has_after: z.boolean(),
});

export const httpKo = z.object({
  code: z.number().int().optional(),
  http_status_code: z.number().int().optional(),
});

export type PaEventWire = z.infer<typeof paEventSchema>;
