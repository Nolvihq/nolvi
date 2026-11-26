import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { LayoutTemplate, MoreHorizontal } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Skeleton } from "@/shared/ui/skeleton";
import { PageError } from "@/shared/ui/page-states";
import { cn } from "@/shared/lib/utils";
import { i18n } from "@/shared/i18n";
import { formatDate } from "@/shared/lib/format";
import {
  useTemplates,
  useCreateTemplate,
  useUpdateTemplate,
  useDeleteTemplate,
  useCreateFromTemplate,
} from "@/entities/template/api";
import type { Template } from "@/entities/template/model";
import { useDeals } from "@/entities/deal/api";

// Page Templates (couche `pages`). Couvre PROP-02 côté front (03-UI-SPEC "Templates page") : table
// dense (Nom / Modifié le muted / actions). Action principale "Utiliser ce template" -> Dialog
// "Choisir le deal" (Select via useDeals + titre) -> POST /api/proposals/from-template (deal RÉSOLU,
// jamais hardcodé : une proposition appartient à un deal) -> navigate vers l'éditeur (Plan 05) + toast.
// DropdownMenu par ligne : Renommer (Dialog) + Supprimer (AlertDialog). CTA "Nouveau template" crée un
// template vierge puis navigue vers l'éditeur de template (Plan 05). 4 états obligatoires.

const SKELETON_ROWS = 5;

export function TemplatesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: templates, isPending, isError, refetch } = useTemplates();

  const [useDialogTemplate, setUseDialogTemplate] = useState<Template | null>(null);
  const [renameTemplate, setRenameTemplate] = useState<Template | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Template | null>(null);

  // Nouveau template vierge -> navigue vers l'éditeur de template (route livrée Plan 05).
  const createTemplate = useCreateTemplate((template) =>
    navigate(`/proposals/templates/${template.id}/edit`),
  );

  const deleteTemplate = useDeleteTemplate(() => setPendingDelete(null));

  return (
    <div>
      <header className="mb-8 flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">
          {t("templates:page.title")}
        </h1>
        <Button
          onClick={() => createTemplate.mutate(i18n.t("templates:page.default_name"))}
          disabled={createTemplate.isPending}
        >
          {createTemplate.isPending ? t("templates:page.creating") : t("templates:page.new")}
        </Button>
      </header>

      <TableContainer>
        {isPending ? (
          <LoadingState />
        ) : isError ? (
          <PageError onRetry={() => refetch()} />
        ) : templates.length === 0 ? (
          <EmptyState
            onCreate={() => createTemplate.mutate(i18n.t("templates:page.default_name"))}
            disabled={createTemplate.isPending}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("templates:page.col_name")}</TableHead>
                <TableHead>{t("templates:page.col_modified")}</TableHead>
                <TableHead className="text-right">{t("templates:page.col_actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {templates.map((template) => (
                <TableRow
                  key={template.id}
                  className="group h-11 cursor-pointer hover:bg-slate-50"
                  onClick={() => navigate(`/proposals/templates/${template.id}/edit`)}
                >
                  <TableCell className="font-medium">{template.name}</TableCell>
                  <TableCell className="text-slate-500">
                    {formatDate(template.updatedAt)}
                  </TableCell>
                  <TableCell
                    className="text-right"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-end gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setUseDialogTemplate(template)}
                      >
                        {t("templates:row.use")}
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-900"
                            aria-label={t("templates:page.actions_label")}
                          >
                            <MoreHorizontal className="h-4 w-4" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setRenameTemplate(template)}>
                            {t("templates:row.rename")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            destructive
                            onSelect={() => setPendingDelete(template)}
                          >
                            {t("common:actions.delete")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </TableContainer>

      <UseTemplateDialog
        template={useDialogTemplate}
        onOpenChange={(open) => !open && setUseDialogTemplate(null)}
        onCreated={(proposal) => {
          setUseDialogTemplate(null);
          navigate(`/proposals/${proposal.id}`);
        }}
      />

      <RenameTemplateDialog
        template={renameTemplate}
        onOpenChange={(open) => !open && setRenameTemplate(null)}
      />

      <AlertDialog
        open={pendingDelete != null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("templates:delete.title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("templates:delete.body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline" disabled={deleteTemplate.isPending}>
                {t("common:actions.cancel")}
              </Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button
                className={cn("bg-red-600 text-white hover:bg-red-600/90")}
                disabled={deleteTemplate.isPending}
                onClick={(e) => {
                  e.preventDefault();
                  if (pendingDelete) deleteTemplate.mutate(pendingDelete.id);
                }}
              >
                {deleteTemplate.isPending ? t("templates:delete.pending") : t("common:actions.delete")}
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// Dialog "Utiliser ce template" : résout le deal (Select via useDeals, REQUIS) + le titre, puis
// POST from-template -> navigate éditeur. Le deal n'est JAMAIS hardcodé (une proposition appartient à
// un deal — décision Phase 3).
interface UseTemplateDialogProps {
  template: Template | null;
  onOpenChange: (open: boolean) => void;
  onCreated: (proposal: import("@kessel/shared").ProposalDto) => void;
}

function UseTemplateDialog({ template, onOpenChange, onCreated }: UseTemplateDialogProps) {
  const { t } = useTranslation();
  const open = template != null;
  const { data: deals } = useDeals();
  const [dealId, setDealId] = useState("");
  const [title, setTitle] = useState("");
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (open) {
      setDealId("");
      setTitle(template ? template.name : "");
      setTouched(false);
    }
  }, [open, template]);

  const createFromTemplate = useCreateFromTemplate(onCreated);

  const dealMissing = dealId === "";
  const titleMissing = title.trim() === "";

  const submit = () => {
    setTouched(true);
    if (!template || dealMissing || titleMissing) return;
    createFromTemplate.mutate({ templateId: template.id, dealId, title: title.trim() });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("templates:use_dialog.title")}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col">
            <Label htmlFor="deal" className="mb-1.5">
              {t("templates:use_dialog.deal_label")}
            </Label>
            <Select value={dealId || undefined} onValueChange={setDealId}>
              <SelectTrigger
                id="deal"
                className={cn(touched && dealMissing && "border-red-400")}
              >
                <SelectValue placeholder={t("templates:use_dialog.deal_placeholder")} />
              </SelectTrigger>
              <SelectContent>
                {(deals ?? []).map((deal) => (
                  <SelectItem key={deal.id} value={deal.id}>
                    {deal.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {touched && dealMissing && (
              <p className="mt-1 text-xs text-red-600">{t("templates:use_dialog.deal_required")}</p>
            )}
          </div>

          <div className="flex flex-col">
            <Label htmlFor="title" className="mb-1.5">
              {t("templates:use_dialog.title_label")}
            </Label>
            <Input
              id="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className={cn(touched && titleMissing && "border-red-400")}
            />
            {touched && titleMissing && (
              <p className="mt-1 text-xs text-red-600">{t("templates:use_dialog.title_required")}</p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={createFromTemplate.isPending}
          >
            {t("common:actions.cancel")}
          </Button>
          <Button type="button" onClick={submit} disabled={createFromTemplate.isPending}>
            {createFromTemplate.isPending ? t("templates:page.creating") : t("templates:use_dialog.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Dialog "Renommer" : édite le seul champ saisi d'un template (le corps passe par l'éditeur Plan 05).
interface RenameTemplateDialogProps {
  template: Template | null;
  onOpenChange: (open: boolean) => void;
}

function RenameTemplateDialog({ template, onOpenChange }: RenameTemplateDialogProps) {
  const { t } = useTranslation();
  const open = template != null;
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (open && template) {
      setName(template.name);
      setTouched(false);
    }
  }, [open, template]);

  const updateTemplate = useUpdateTemplate(template?.id ?? "", () => onOpenChange(false));
  const nameMissing = name.trim() === "";

  const submit = () => {
    setTouched(true);
    if (!template || nameMissing) return;
    updateTemplate.mutate(name.trim());
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("templates:rename_dialog.title")}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col">
          <Label htmlFor="template-name" className="mb-1.5">
            {t("templates:rename_dialog.name_label")}
          </Label>
          <Input
            id="template-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={cn(touched && nameMissing && "border-red-400")}
            autoFocus
          />
          {touched && nameMissing && (
            <p className="mt-1 text-xs text-red-600">{t("templates:rename_dialog.name_required")}</p>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={updateTemplate.isPending}
          >
            {t("common:actions.cancel")}
          </Button>
          <Button type="button" onClick={submit} disabled={updateTemplate.isPending}>
            {updateTemplate.isPending ? t("common:actions.saving") : t("common:actions.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LoadingState() {
  return (
    <div>
      {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
        <div
          key={i}
          className="flex h-11 items-center gap-4 border-b border-slate-100 px-4 last:border-0"
        >
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="ml-auto h-4 w-40" />
        </div>
      ))}
    </div>
  );
}

function EmptyState({ onCreate, disabled }: { onCreate: () => void; disabled: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      <LayoutTemplate className="h-10 w-10 text-slate-300" />
      <h2 className="text-base font-semibold text-slate-900">{t("templates:empty.title")}</h2>
      <p className="max-w-sm text-sm text-slate-500">
        {t("templates:empty.body")}
      </p>
      <Button onClick={onCreate} disabled={disabled} className="mt-1">
        {t("templates:empty.cta")}
      </Button>
    </div>
  );
}
