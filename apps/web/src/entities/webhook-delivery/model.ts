import { i18n } from "@/shared/i18n";

// Modèle de l'entité WebhookDelivery côté web (couche `entities`).
//
// WebhookDeliveryDto : shape retournée par GET /api/settings/webhooks/deliveries.
// DELIVERY_STATUS_META : lookup badge par statut (PENDING / DELIVERED / FAILED) ; `label` est lu à l'appel.

export interface WebhookDeliveryDto {
  id: string;
  event: string;
  webhookEndpointId: string;
  status: "PENDING" | "DELIVERED" | "FAILED";
  responseCode: number | null;
  attemptCount: number;
  deliveredAt: string | null;
  createdAt: string;
}

export type DeliveryStatus = WebhookDeliveryDto["status"];

export interface DeliveryStatusMeta {
  label: string;
  className: string;
}

export const DELIVERY_STATUS_META: Record<DeliveryStatus, DeliveryStatusMeta> = {
  PENDING: {
    get label() {
      return i18n.t("settings-api:deliveries.status_pending");
    },
    className: "bg-yellow-100 text-yellow-700",
  },
  DELIVERED: {
    get label() {
      return i18n.t("settings-api:deliveries.status_delivered");
    },
    className: "bg-green-100 text-green-700",
  },
  FAILED: {
    get label() {
      return i18n.t("settings-api:deliveries.status_failed");
    },
    className: "bg-red-100 text-red-700",
  },
};
