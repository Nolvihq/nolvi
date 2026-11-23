import { describe, expect, it } from "vitest";
import type { FirstRunChecklistDto, InstanceStatusDto } from "@kessel/shared";
import { checklistHiddenKey, checklistView, instanceAiLine, instanceLines } from "./model";

const INSTANCE: InstanceStatusDto = {
  smtp: true,
  stripe: false,
  ai: { configured: true, provider: "anthropic", model: "claude-test", modelStatus: "untested" },
  publicUrlIsLocal: true,
};

function dto(over: Partial<FirstRunChecklistDto> = {}, done: boolean[] = [false, false, false, false]): FirstRunChecklistDto {
  const [legal, client, proposal, invoice] = done;
  return {
    orgId: "org-1",
    steps: {
      legalIdentity: { done: legal, missing: legal ? [] : [{ scope: "seller", field: "siret" }] },
      firstClient: { done: client },
      firstProposalSent: { done: proposal },
      firstInvoiceIssued: { done: invoice },
    },
    doneCount: done.filter(Boolean).length,
    total: 4,
    instance: null,
    ...over,
  };
}

describe("checklistView", () => {
  it("renvoie none quand les 4 étapes sont faites, masquée ou non", () => {
    const all = dto({}, [true, true, true, true]);
    expect(checklistView(all, false)).toEqual({ kind: "none" });
    expect(checklistView(all, true)).toEqual({ kind: "none" });
  });

  it("renvoie hidden-line quand masquée et incomplète", () => {
    expect(checklistView(dto({}, [true, false, false, false]), true)).toEqual({ kind: "hidden-line" });
  });

  it("renvoie la carte sinon, avec les 4 étapes dans l'ordre identité, client, proposition, facture", () => {
    const view = checklistView(dto({}, [false, true, false, false]), false);
    if (view.kind !== "card") throw new Error("carte attendue");
    expect(view.doneCount).toBe(1);
    expect(view.steps.map((s) => s.key)).toEqual(["legalIdentity", "firstClient", "firstProposalSent", "firstInvoiceIssued"]);
    expect(view.steps.map((s) => s.done)).toEqual([false, true, false, false]);
  });

  it("porte les champs légaux manquants sur la première étape seulement", () => {
    const view = checklistView(dto({}, [false, false, false, false]), false);
    if (view.kind !== "card") throw new Error("carte attendue");
    expect(view.steps[0].missing).toEqual([{ scope: "seller", field: "siret" }]);
    expect(view.steps[1].missing).toEqual([]);
  });

  it("recopie l'instance du DTO sans la déduire", () => {
    const withInstance = checklistView(dto({ instance: INSTANCE }), false);
    const without = checklistView(dto({ instance: null }), false);
    if (withInstance.kind !== "card" || without.kind !== "card") throw new Error("carte attendue");
    expect(withInstance.instance).toBe(INSTANCE);
    expect(without.instance).toBeNull();
  });

  it("lit le décompte du DTO, jamais des étapes", () => {
    const view = checklistView(dto({ doneCount: 3 }, [false, false, false, false]), false);
    if (view.kind !== "card") throw new Error("carte attendue");
    expect(view.doneCount).toBe(3);
  });
});

describe("checklistHiddenKey", () => {
  it("contient l'identifiant de l'org", () => {
    expect(checklistHiddenKey("org-1")).toContain("org-1");
    expect(checklistHiddenKey("org-1")).toBe("kessel.first-run-checklist.hidden.org-1");
  });

  it("distingue deux orgs", () => {
    expect(checklistHiddenKey("org-1")).not.toBe(checklistHiddenKey("org-2"));
  });
});

describe("instanceLines", () => {
  it("ordonne SMTP, Stripe, IA puis l'URL locale", () => {
    const lines = instanceLines({ ...INSTANCE, stripe: true });
    expect(lines.map((l) => l.key)).toEqual(["smtp", "stripe", "ai", "publicUrl"]);
  });

  it("omet la ligne URL quand l'URL publique n'est pas locale", () => {
    const lines = instanceLines({ ...INSTANCE, publicUrlIsLocal: false });
    expect(lines.map((l) => l.key)).toEqual(["smtp", "stripe", "ai"]);
  });

  it("marque ok les services configurés avec le texte de l'UI-SPEC", () => {
    const lines = instanceLines({ smtp: true, stripe: true, ai: { configured: true, provider: "anthropic", model: "claude-test", modelStatus: "untested" }, publicUrlIsLocal: false });
    expect(lines.every((l) => l.ok)).toBe(true);
    expect(lines.map((l) => l.text)).toEqual([
      "Email (SMTP) : configuré.",
      "Paiement (Stripe) : configuré.",
      "IA : configurée (anthropic, claude-test). Modèle non testé.",
    ]);
  });

  it("explique la conséquence de chaque service non configuré", () => {
    const lines = instanceLines({ smtp: false, stripe: false, ai: { configured: false, provider: null, model: null, modelStatus: null }, publicUrlIsLocal: false });
    expect(lines.every((l) => !l.ok)).toBe(true);
    expect(lines.map((l) => l.text)).toEqual([
      "Email (SMTP) non configuré : pas de vérification d'email, pas de réinitialisation par email, pas d'export mensuel des factures.",
      "Paiement (Stripe) non configuré : les liens de paiement ne sont pas disponibles.",
      "IA non configurée : la génération de propositions par IA est indisponible.",
    ]);
  });

  it("signale l'URL locale comme un point d'attention", () => {
    const url = instanceLines(INSTANCE).find((l) => l.key === "publicUrl");
    expect(url).toEqual({
      key: "publicUrl",
      ok: false,
      text: "L'URL publique de l'instance pointe vers localhost : les liens des emails ne fonctionneront pas depuis une autre machine.",
    });
  });
});

describe("instanceAiLine", () => {
  it("modèle testé : le dit avec le fournisseur et le modèle", () => {
    expect(instanceAiLine({ configured: true, provider: "anthropic", model: "m-1", modelStatus: "tested" })).toBe(
      "IA : configurée (anthropic, m-1). Modèle testé par le projet.",
    );
  });

  it("modèle non testé : le dit", () => {
    expect(instanceAiLine({ configured: true, provider: "anthropic", model: "m-1", modelStatus: "untested" })).toBe(
      "IA : configurée (anthropic, m-1). Modèle non testé.",
    );
  });

  it("IA non configurée : texte de la phase 4 inchangé", () => {
    expect(instanceAiLine({ configured: false, provider: null, model: null, modelStatus: null })).toBe(
      "IA non configurée : la génération de propositions par IA est indisponible.",
    );
  });

  it("la ligne de l'instance reprend instanceAiLine et reste verte quand l'IA est configurée", () => {
    const line = instanceLines({
      ...INSTANCE,
      ai: { configured: true, provider: "fournisseur-x", model: "m-2", modelStatus: "tested" },
    }).find((l) => l.key === "ai");

    expect(line).toEqual({
      key: "ai",
      ok: true,
      text: "IA : configurée (fournisseur-x, m-2). Modèle testé par le projet.",
    });
  });
});
