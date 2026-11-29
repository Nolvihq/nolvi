import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { OrgExportListDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { useAccessState } from "@/entities/access/api";
import { DeleteOrgDialog } from "@/features/delete-org/ui/delete-org-dialog";

// Carte 3 : suppression de l'organisation et du compte (RGPD-02, D-16 à D-18, 04-UI-SPEC Surface 8).
// Aucune suppression directe depuis la carte : le bouton ouvre le dialogue à quatre prérequis.
// Kessel n'est pas l'archive légale de l'owner : la copie le dit (D-16).

export function DeleteOrgCard({ list }: { list: OrgExportListDto }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { data: access } = useAccessState();
  const orgName = access?.orgName ?? "";

  return (
    <section className="flex max-w-3xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-base font-semibold text-red-600">{t("settings-data:delete.title")}</h2>
      <p className="text-sm text-slate-600">{t("settings-data:delete.body")}</p>
      <div>
        <DeleteOrgDialog
          open={open}
          onOpenChange={setOpen}
          orgName={orgName}
          list={list}
          trigger={
            <Button variant="outline" className="text-red-600" disabled={orgName === ""}>
              {t("settings-data:delete.open")}
            </Button>
          }
        />
      </div>
    </section>
  );
}
