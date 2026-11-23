import type { McpConnectionDto } from "@kessel/shared";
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
import { useRevokeMcpConnection } from "@/entities/mcp-connection/api";
import { revokeDialogBody } from "@/entities/mcp-connection/model";

// RevokeConnectionDialog : confirmation avant de couper la connexion d'un assistant (MCP-04, D-04, U-17, U-21).
// Calque de RevokeKeyDialog. Le dialogue ne se ferme qu'au succès : en cas d'échec, la ligne reste et l'utilisateur
// peut réessayer. Le nom d'assistant (non fiable) est assaini par revokeDialogBody et rendu en texte brut.

interface RevokeConnectionDialogProps {
  target: McpConnectionDto | null;
  currentUserId: string;
  onOpenChange: (open: boolean) => void;
}

export function RevokeConnectionDialog({ target, currentUserId, onOpenChange }: RevokeConnectionDialogProps) {
  const { mutate: revoke, isPending } = useRevokeMcpConnection(() => onOpenChange(false));

  function handleRevoke(event: React.MouseEvent) {
    // Radix ferme l'AlertDialog au clic sur l'action : on retient la fermeture jusqu'au succès.
    event.preventDefault();
    if (!target) return;
    revoke(target.id);
  }

  return (
    <AlertDialog
      open={target !== null}
      // Pas de fermeture (Échap, clic extérieur) pendant l'appel.
      onOpenChange={(open) => {
        if (!isPending) onOpenChange(open);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Révoquer cette connexion ?</AlertDialogTitle>
          <AlertDialogDescription>{target ? revokeDialogBody(target, currentUserId) : ""}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Annuler</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleRevoke}
            disabled={isPending}
            className="border border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
          >
            {isPending ? "Révocation…" : "Révoquer"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
