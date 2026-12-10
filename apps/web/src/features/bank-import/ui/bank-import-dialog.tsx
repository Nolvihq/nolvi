import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { BANK_FILE_EXTENSIONS, type BankImportResultDto } from "@nolvi/shared";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { toast } from "@/shared/ui/sonner";
import { useImportBankStatement } from "@/entities/bank/api";
import { apiErrorMessage } from "@/entities/bank/model";
import { checkBankFile } from "../model";

// Import d'un relevé bancaire (CAMT.053, OFX ou CSV) : contrôle de taille et d'extension avant envoi, puis résumé
// du serveur ou son message d'erreur traduit (ligne en cause comprise). Le serveur reste l'autorité.

const ACCEPT = BANK_FILE_EXTENSIONS.join(",");

interface BankImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function BankImportDialog({ open, onOpenChange }: BankImportDialogProps) {
  const { t } = useTranslation();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<BankImportResultDto | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { mutate, isPending } = useImportBankStatement();

  const reset = () => {
    setFile(null);
    setResult(null);
  };

  const handleOpenChange = (next: boolean) => {
    if (isPending) return;
    if (!next) reset();
    onOpenChange(next);
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0] ?? null;
    if (!selected) return;
    const check = checkBankFile(selected);
    if (!check.ok) {
      toast.error(check.key === "too_large" ? t("banking:import.too_large") : t("banking:import.bad_extension"));
      event.target.value = "";
      return;
    }
    setFile(selected);
  };

  const handleImport = () => {
    if (!file) return;
    mutate(file, {
      onSuccess: (data) => setResult(data),
      onError: (error) => toast.error(apiErrorMessage(error) ?? t("banking:import.failed")),
    });
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("banking:import.title")}</DialogTitle>
          <p className="text-sm text-slate-500">{t("banking:import.hint")}</p>
        </DialogHeader>

        {result ? (
          <ImportSummary result={result} />
        ) : (
          <div className="flex flex-col gap-3">
            <button
              type="button"
              className="rounded-lg border-2 border-dashed border-slate-200 p-6 text-center text-sm text-slate-500 hover:border-slate-400"
              onClick={() => fileInputRef.current?.click()}
              disabled={isPending}
            >
              {file ? <span className="font-medium text-slate-900">{file.name}</span> : t("banking:import.pick_file")}
            </button>
            <input ref={fileInputRef} type="file" accept={ACCEPT} className="hidden" onChange={handleFileChange} />
            {file && !isPending && (
              <button
                type="button"
                className="self-start text-xs text-slate-500 underline"
                onClick={() => {
                  setFile(null);
                  if (fileInputRef.current) fileInputRef.current.value = "";
                }}
              >
                {t("banking:import.change")}
              </button>
            )}
          </div>
        )}

        <DialogFooter>
          {result ? (
            <Button variant="outline" onClick={() => handleOpenChange(false)}>
              {t("banking:import.close")}
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)} disabled={isPending}>
                {t("banking:import.cancel")}
              </Button>
              <Button type="button" onClick={handleImport} disabled={!file || isPending}>
                {isPending ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    {t("banking:import.importing")}
                  </>
                ) : (
                  t("banking:import.submit")
                )}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImportSummary({ result }: { result: BankImportResultDto }) {
  const { t } = useTranslation();
  return (
    <ul className="flex flex-col gap-1 text-sm text-slate-700">
      <li>{t("banking:import.summary.credits", { count: result.parsedCredits })}</li>
      <li>{t("banking:import.summary.created", { count: result.created })}</li>
      <li>{t("banking:import.summary.duplicates", { count: result.duplicates })}</li>
      <li>{t("banking:import.summary.safe", { count: result.safe })}</li>
      <li>{t("banking:import.summary.review", { count: result.review })}</li>
      <li>{t("banking:import.summary.unmatched", { count: result.unmatched })}</li>
    </ul>
  );
}
