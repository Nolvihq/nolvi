import { useTranslation } from "react-i18next";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";

// Champ « Régime de TVA » partagé entre /settings/vat et l'assistant d'onboarding (UI-SPEC U-06).
// Contrôlé : la valeur et l'enregistrement restent chez le parent.

interface VatRegimeFieldProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}

export function VatRegimeField({ value, onChange, disabled }: VatRegimeFieldProps) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="vat-regime">{t("settings_vat.regime.label")}</Label>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id="vat-regime">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="FRANCHISE">{t("settings_vat.regime.franchise")}</SelectItem>
          <SelectItem value="NORMAL">{t("settings_vat.regime.normal")}</SelectItem>
          <SelectItem value="INTRACOM">{t("settings_vat.regime.intracom")}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}
