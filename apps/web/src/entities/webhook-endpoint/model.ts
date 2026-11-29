import { z } from "zod";
import { i18n } from "@/shared/i18n";

// Modèle de l'entité WebhookEndpoint côté web (couche `entities`).
//
// WebhookEndpointDto : shape retournée par GET /api/settings/webhooks (sans secret).
// addEndpointSchema : validation Zod (url + ≥1 événement) — miroir de CreateWebhookEndpointDto côté serveur.
// WEBHOOK_EVENT_OPTIONS : options pour les checkboxes événements (4 types supportés).

export interface WebhookEndpointDto {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  createdAt: string;
}

// `label` est un getter : le libellé est lu à l'appel, dans la langue active.
export const WEBHOOK_EVENT_OPTIONS = [
  {
    value: "deal.created",
    get label() {
      return i18n.t("settings-api:events.deal_created");
    },
  },
  {
    value: "proposal.signed",
    get label() {
      return i18n.t("settings-api:events.proposal_signed");
    },
  },
  {
    value: "project.created",
    get label() {
      return i18n.t("settings-api:events.project_created");
    },
  },
  {
    value: "payment.received",
    get label() {
      return i18n.t("settings-api:events.payment_received");
    },
  },
] as const;

export type WebhookEventValue = (typeof WEBHOOK_EVENT_OPTIONS)[number]["value"];

const ALLOWED_EVENTS = WEBHOOK_EVENT_OPTIONS.map((e) => e.value) as [string, ...string[]];

export const addEndpointSchema = z.object({
  url: z.string().url({ error: () => i18n.t("settings-api:errors.url_invalid") }),
  events: z
    .array(z.enum(ALLOWED_EVENTS as [WebhookEventValue, ...WebhookEventValue[]]))
    .min(1, { error: () => i18n.t("settings-api:errors.events_required") }),
});

export type AddEndpointFormValues = z.output<typeof addEndpointSchema>;
