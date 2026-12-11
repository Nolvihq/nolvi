import { describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { refundBadge } from "@/entities/refund/model";
import { nextAnnouncement } from "./use-status-announcement";

// Annonce lecteur d'écran : un texte par changement réel de libellé, jamais au premier rendu ni sans changement.
// Les effets ne tournent pas au rendu serveur : on teste la fonction pure que le hook ne fait que câbler.

const announce = (label: string) => i18n.t("refund:sr.status_changed", { label });

// Rejoue ce que fait le hook : la référence garde le libellé précédent, l'état garde la dernière annonce.
function replay(labels: readonly string[]): string[] {
  let previous: string | null = null;
  let announcement = "";
  return labels.map((label) => {
    const next = nextAnnouncement(previous, label, announce);
    if (next !== null) announcement = next;
    previous = label;
    return announcement;
  });
}

describe("nextAnnouncement", () => {
  it("rien au premier rendu", () => {
    expect(nextAnnouncement(null, "Bloqué", announce)).toBeNull();
  });

  it("rien quand le libellé ne change pas", () => {
    expect(nextAnnouncement("En cours", "En cours", announce)).toBeNull();
  });

  it("annonce le nouveau libellé quand il change", () => {
    expect(nextAnnouncement("Bloqué", "En cours", announce)).toBe("Statut du remboursement : En cours");
  });

  it("UI stale data : BLOCKED puis PENDING donne une annonce non vide, un nouveau rendu PENDING la garde", () => {
    const blocked = i18n.t(refundBadge({ status: "BLOCKED" }).labelKey);
    const pending = i18n.t(refundBadge({ status: "PENDING" }).labelKey);
    const [first, second, third] = replay([blocked, pending, pending]);
    expect(first).toBe("");
    expect(second).not.toBe("");
    expect(second).toContain(pending);
    expect(third).toBe(second);
  });
});
