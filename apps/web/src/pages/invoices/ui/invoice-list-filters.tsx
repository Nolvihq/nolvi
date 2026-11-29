import { useTranslation } from "react-i18next";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import type { InvoiceListFilters as Filters } from "@/entities/invoice/list";
import { INVOICE_STATUS_META, type InvoiceDisplayStatus } from "@/entities/invoice/status";

// Barre de filtres de la liste des factures : statut, client, période (date d'émission,
// création pour un brouillon). L'état vit dans l'URL, géré par la page.

interface ClientOption {
  id: string;
  name: string;
}

interface InvoiceListFiltersProps {
  filters: Filters;
  clients: readonly ClientOption[];
  onChange: (next: Filters) => void;
}

const ALL = "ALL";
const STATUS_ORDER: readonly InvoiceDisplayStatus[] = ["DRAFT", "ISSUED", "OVERDUE", "PAID", "CREDIT_NOTE"];

export function InvoiceListFilters({ filters, clients, onChange }: InvoiceListFiltersProps) {
  const { t } = useTranslation();
  return (
    <div className="mb-6 flex flex-wrap items-end gap-2">
      <div className="flex w-44 flex-col">
        <Label htmlFor="invoice-filter-status" className="mb-1.5">
          {t("invoice-list:filters.status")}
        </Label>
        <Select
          value={filters.status}
          onValueChange={(value) => onChange({ ...filters, status: value as Filters["status"] })}
        >
          <SelectTrigger id="invoice-filter-status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("invoice-list:filters.all_statuses")}</SelectItem>
            {STATUS_ORDER.map((status) => (
              <SelectItem key={status} value={status}>
                {INVOICE_STATUS_META[status].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex w-56 flex-col">
        <Label htmlFor="invoice-filter-client" className="mb-1.5">
          {t("invoice-list:filters.client")}
        </Label>
        <Select value={filters.clientOrgId} onValueChange={(value) => onChange({ ...filters, clientOrgId: value })}>
          <SelectTrigger id="invoice-filter-client">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("invoice-list:filters.all_clients")}</SelectItem>
            {clients.map((client) => (
              <SelectItem key={client.id} value={client.id}>
                {client.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col">
        <Label htmlFor="invoice-filter-from" className="mb-1.5">
          {t("invoice-list:filters.from")}
        </Label>
        <Input
          id="invoice-filter-from"
          type="date"
          value={filters.from ?? ""}
          onChange={(e) => onChange({ ...filters, from: e.target.value || null })}
        />
      </div>

      <div className="flex flex-col">
        <Label htmlFor="invoice-filter-to" className="mb-1.5">
          {t("invoice-list:filters.to")}
        </Label>
        <Input
          id="invoice-filter-to"
          type="date"
          value={filters.to ?? ""}
          onChange={(e) => onChange({ ...filters, to: e.target.value || null })}
        />
      </div>
    </div>
  );
}
