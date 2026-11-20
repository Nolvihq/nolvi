import { describe, expect, it } from "vitest";
import type { FirstRunChecklistDto, InstanceStatusDto } from "@kessel/shared";
import { checklistHiddenKey, checklistView } from "./model";

const INSTANCE: InstanceStatusDto = {
  smtp: true,
  stripe: false,
  ai: { configured: true, provider: "anthropic" },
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
