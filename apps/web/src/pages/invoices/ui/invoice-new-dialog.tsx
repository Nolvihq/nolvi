import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Button } from "@/shared/ui/button";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { useClientOrgs } from "@/entities/client-org/api";
import { useProjects } from "@/entities/project/api";

// Dialog « Nouvelle facture » (D-01) : choix du client et/ou du projet, puis navigation vers la
// composition /invoices/new. Choisir un projet pré-sélectionne son client et verrouille le champ client.

interface InvoiceNewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Radix Select interdit la valeur "" sur un item : sentinelle pour « Aucun projet ».
const NO_PROJECT = "__none__";

export function InvoiceNewDialog({ open, onOpenChange }: InvoiceNewDialogProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: clients = [] } = useClientOrgs();
  const { data: projects = [] } = useProjects();
  const [clientOrgId, setClientOrgId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!open) return;
    setClientOrgId("");
    setProjectId("");
    setTouched(false);
  }, [open]);

  const selectedProject = projects.find((p) => p.id === projectId);
  const clientLocked = selectedProject?.clientOrgId != null;
  const visibleProjects = useMemo(
    () => (clientOrgId ? projects.filter((p) => p.clientOrgId === clientOrgId) : projects),
    [projects, clientOrgId],
  );
  const canContinue = clientOrgId !== "" || projectId !== "";

  const handleProjectChange = (value: string) => {
    setTouched(true);
    if (value === NO_PROJECT) {
      setProjectId("");
      return;
    }
    setProjectId(value);
    const project = projects.find((p) => p.id === value);
    if (project?.clientOrgId) setClientOrgId(project.clientOrgId);
  };

  const handleClientChange = (value: string) => {
    setTouched(true);
    setClientOrgId(value);
    // Un projet d'un autre client n'est plus cohérent avec le nouveau choix.
    const current = projects.find((p) => p.id === projectId);
    if (current && current.clientOrgId !== value) setProjectId("");
  };

  const handleContinue = () => {
    if (!canContinue) return;
    const params = new URLSearchParams();
    if (clientOrgId) params.set("clientOrgId", clientOrgId);
    if (projectId) params.set("projectId", projectId);
    onOpenChange(false);
    navigate(`/invoices/new?${params.toString()}`);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("invoice-list:new_dialog.title")}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col">
            <Label htmlFor="invoice-new-client" className="mb-1.5">
              {t("invoice-list:new_dialog.client")}
            </Label>
            <Select value={clientOrgId} onValueChange={handleClientChange} disabled={clientLocked}>
              <SelectTrigger id="invoice-new-client" className={clientLocked ? "text-slate-500" : undefined}>
                <SelectValue placeholder={t("invoice-list:new_dialog.client_placeholder")} />
              </SelectTrigger>
              <SelectContent>
                {clients.map((client) => (
                  <SelectItem key={client.id} value={client.id}>
                    {client.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col">
            <Label htmlFor="invoice-new-project" className="mb-1.5">
              {t("invoice-list:new_dialog.project")}
            </Label>
            <Select value={projectId === "" ? NO_PROJECT : projectId} onValueChange={handleProjectChange}>
              <SelectTrigger id="invoice-new-project">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PROJECT}>{t("invoice-list:new_dialog.no_project")}</SelectItem>
                {visibleProjects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1 text-xs text-slate-500">
              {t("invoice-list:new_dialog.project_help")}
            </p>
          </div>

          {touched && !canContinue && (
            <p className="text-xs text-red-600">{t("invoice-list:new_dialog.selection_required")}</p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("invoice-list:new_dialog.cancel")}
          </Button>
          <Button type="button" onClick={handleContinue} disabled={!canContinue}>
            {t("invoice-list:new_dialog.continue")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
