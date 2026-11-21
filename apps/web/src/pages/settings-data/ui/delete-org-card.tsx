import { useState } from "react";
import type { OrgExportListDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { useAccessState } from "@/entities/access/api";
import { DeleteOrgDialog } from "@/features/delete-org/ui/delete-org-dialog";

// Carte 3 : suppression de l'organisation et du compte (RGPD-02, D-16 à D-18, 04-UI-SPEC Surface 8).
// Aucune suppression directe depuis la carte : le bouton ouvre le dialogue à quatre prérequis.
// Kessel n'est pas l'archive légale de l'owner : la copie le dit (D-16).

const TITLE = "Supprimer l'organisation";
const BODY =
  "Votre compte, votre organisation, toutes vos données et tous vos fichiers sont supprimés immédiatement. Les autres membres perdent l'accès. Kessel n'est pas votre archive légale : conservez vos factures vous-même.";
const OPEN_LABEL = "Supprimer l'organisation…";

export function DeleteOrgCard({ list }: { list: OrgExportListDto }) {
  const [open, setOpen] = useState(false);
  const { data: access } = useAccessState();
  const orgName = access?.orgName ?? "";

  return (
    <section className="flex max-w-3xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-base font-semibold text-red-600">{TITLE}</h2>
      <p className="text-sm text-slate-600">{BODY}</p>
      <div>
        <DeleteOrgDialog
          open={open}
          onOpenChange={setOpen}
          orgName={orgName}
          list={list}
          trigger={
            <Button variant="outline" className="text-red-600" disabled={orgName === ""}>
              {OPEN_LABEL}
            </Button>
          }
        />
      </div>
    </section>
  );
}
