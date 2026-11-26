import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { contactFormSchema } from "@/entities/contact/model";
import { activityFormSchema, activityTypeLabel } from "@/entities/deal-activity/model";
import { TimelineItem } from "@/entities/deal-activity/ui/timeline-item";
import { i18n } from "@/shared/i18n";
import { dealFormSchema, markLostFormSchema } from "./model";
import { DEAL_STATUS_META } from "./status";
import { DealCard } from "./ui/deal-card";
import { KanbanColumn } from "./ui/kanban-column";

// Les libellés de statut et les messages zod sont lus à l'appel : la langue active à ce moment-là fait foi.

const DEAL = {
  id: "d1",
  title: "Refonte du site",
  contactId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
  status: "LEAD",
  amount: "1234.5",
  position: 0,
  clientOrgId: null,
} as never;

describe("entities/deal en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche les quatre statuts de deal en anglais, badges inchangés", () => {
    expect(DEAL_STATUS_META.LEAD.label).toBe("Lead");
    expect(DEAL_STATUS_META.PROPOSAL_SENT.label).toBe("Proposal sent");
    expect(DEAL_STATUS_META.WON.label).toBe("Won");
    expect(DEAL_STATUS_META.LOST.label).toBe("Lost");
    expect(DEAL_STATUS_META.WON.badge).toBe("bg-green-100 text-green-700");
  });

  it("rend une colonne kanban vide et une carte de deal en anglais", () => {
    const column = renderToStaticMarkup(createElement(KanbanColumn, { status: "PROPOSAL_SENT", count: 0 }));
    expect(column).toContain("Proposal sent");
    expect(column).toContain("No deals in this column");

    const card = renderToStaticMarkup(createElement(DealCard, { deal: DEAL, contactName: "Ada" }));
    expect(card).toContain("€1,234.50");
  });

  it("renvoie les messages de validation en anglais", () => {
    const deal = dealFormSchema.safeParse({ title: "", contactId: "x", status: "LEAD", amount: -5 });
    expect(deal.success).toBe(false);
    const messages = deal.success ? [] : deal.error.issues.map((issue) => issue.message);
    expect(messages).toEqual(
      expect.arrayContaining(["The title is required", "Select a contact", "The amount must be positive"]),
    );

    const lost = markLostFormSchema.safeParse({ reason: "x".repeat(2001) });
    expect(lost.success ? [] : lost.error.issues.map((issue) => issue.message)).toEqual([
      "The reason must not exceed 2000 characters",
    ]);
  });

  it("renvoie les messages du formulaire contact en anglais", () => {
    const result = contactFormSchema.safeParse({ name: "", email: "pas-un-email" });
    const messages = result.success ? [] : result.error.issues.map((issue) => issue.message);
    expect(messages).toEqual(expect.arrayContaining(["The name is required", "Enter a valid email address"]));
  });

  it("rend les types, les messages et la date d'une activité en anglais", () => {
    expect(activityTypeLabel("CALL")).toBe("Call");
    expect(activityTypeLabel("MEETING")).toBe("Meeting");
    const result = activityFormSchema.safeParse({ type: "NOTE", content: "" });
    expect(result.success ? [] : result.error.issues.map((issue) => issue.message)).toEqual([
      "The content is required",
    ]);
    const html = renderToStaticMarkup(
      createElement(TimelineItem, {
        activity: { id: "a1", dealId: "d1", type: "NOTE", content: "Appel client", createdAt: "2026-11-25T13:32:00Z" },
      }),
    );
    expect(html).toContain("25/11/2026, 14:32");
  });

  it("revient au français après restauration de la langue", async () => {
    await i18n.changeLanguage("fr");
    expect(DEAL_STATUS_META.PROPOSAL_SENT.label).toBe("Proposition envoyée");
    const deal = dealFormSchema.safeParse({ title: "", contactId: "x", status: "LEAD" });
    const messages = deal.success ? [] : deal.error.issues.map((issue) => issue.message);
    expect(messages).toContain("Le titre est requis");
    const contact = contactFormSchema.safeParse({ name: "", email: "x" });
    expect(contact.success ? [] : contact.error.issues.map((issue) => issue.message)).toContain("Le nom est requis");
    const card = renderToStaticMarkup(createElement(DealCard, { deal: DEAL }));
    expect(card).toMatch(/1\s234,50\s€/);
    expect(activityTypeLabel("MEETING")).toBe("Réunion");
  });
});
