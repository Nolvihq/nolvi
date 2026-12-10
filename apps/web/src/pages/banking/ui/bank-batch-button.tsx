import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";

// Bouton « Valider les N correspondances sûres » : présentationnel, la confirmation en deux clics vit dans la page.

interface BankBatchButtonProps {
  /** Nombre de correspondances sûres cochées et encore validables. */
  count: number;
  pending: boolean;
  onClick: () => void;
}

export function BankBatchButton({ count, pending, onClick }: BankBatchButtonProps) {
  const { t } = useTranslation();
  return (
    <Button onClick={onClick} disabled={count === 0 || pending}>
      {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
      {t("banking:batch.button", { count })}
    </Button>
  );
}
