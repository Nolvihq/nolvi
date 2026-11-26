import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TimeEntryStatus, type TimeEntryViewDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { TIME_ENTRIES_KEY } from "@/entities/time-entry/api";
import { ApprovalsTab } from "./approvals-tab";

// Onglet « À approuver » : colonnes, actions, libellés d'accessibilité et état vide suivent la langue active (I18N-01).

const SUBMITTED_ENTRY: TimeEntryViewDto = {
  id: "e1",
  projectId: "p1",
  taskId: null,
  userId: "u1",
  date: "2026-11-20T00:00:00.000Z",
  durationMinutes: 90,
  description: null,
  billable: true,
  hourlyRate: "80.00",
  status: TimeEntryStatus.SUBMITTED,
  approvedById: null,
  approvedAt: null,
  invoicedAt: null,
  createdAt: "2026-11-20T10:00:00.000Z",
  updatedAt: "2026-11-20T10:00:00.000Z",
  projectTitle: "Site Acme",
  taskTitle: null,
  userName: "Alice",
  userEmail: "alice@example.com",
  invoiceStatus: null,
};

function render(entries: TimeEntryViewDto[]): string {
  const client = new QueryClient();
  client.setQueryData([...TIME_ENTRIES_KEY, "approvals"], entries);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ApprovalsTab />
    </QueryClientProvider>,
  );
}

describe("ApprovalsTab en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche l'état vide en anglais", () => {
    const html = render([]);
    expect(html).toContain("Nothing to approve");
    expect(html).toContain("Entries submitted by the team appear here.");
    expect(html).not.toContain("Rien à approuver");
  });

  it("affiche la file, les actions et les libellés d'accessibilité en anglais", () => {
    const html = render([SUBMITTED_ENTRY]);
    expect(html).toContain("Member");
    expect(html).toContain("Billable");
    expect(html).toContain("Yes");
    expect(html).toContain("No task");
    expect(html).toContain("Approve");
    expect(html).toContain("Reject");
    expect(html).toContain('aria-label="Approve the entry from Alice on 20/11/2026"');
    expect(html).toContain('aria-label="Select all"');
    expect(html).not.toContain("Approuver");
    expect(html).not.toContain("Sans tâche");
  });

  it("garde le français d'origine en fr", async () => {
    await i18n.changeLanguage("fr");
    const html = render([SUBMITTED_ENTRY]);
    expect(html).toContain('aria-label="Approuver la saisie de Alice du 20/11/2026"');
    expect(html).toContain("Sans tâche");
    expect(html).toContain("Oui");
  });
});
