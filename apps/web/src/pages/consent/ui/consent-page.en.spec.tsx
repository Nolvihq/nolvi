import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpConnectionDto, McpConsentContextDto } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { NEVER_RIGHTS, consentRights, roleLabel } from "@/entities/mcp-connection/consent";
import { formatConnectionDate, lastUsedLabel, revokeDialogBody, rightsLabel, userCellLabel } from "@/entities/mcp-connection/model";
import { ConsentScreen, type ConsentScreenProps, type ConsentState } from "./consent-page";

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await i18n.changeLanguage("fr");
});

const FRENCH_ACCENT = /[éèêàçùôî]/;

const context = (overrides: Partial<McpConsentContextDto> = {}): McpConsentContextDto => ({
  clientName: "Claude",
  redirectUri: "https://claude.ai/api/mcp/auth_callback",
  orgName: "Agence Dupont",
  role: "owner",
  requestedWrite: true,
  mcpEnabled: true,
  ...overrides,
});

const noop = () => undefined;

function render(state: ConsentState, overrides: Partial<ConsentScreenProps> = {}): string {
  return renderToStaticMarkup(
    <ConsentScreen
      state={state}
      context={context()}
      readOnly={false}
      onReadOnlyChange={noop}
      onDecide={noop}
      onRetry={noop}
      onNavigate={noop}
      {...overrides}
    />,
  );
}

const connection = (overrides: Partial<McpConnectionDto> = {}): McpConnectionDto => ({
  id: "c1",
  clientName: "Claude",
  userId: "u1",
  userLabel: "Camille Durand",
  readOnly: false,
  createdAt: "2026-11-12T14:05:00.000Z",
  lastUsedAt: null,
  ...overrides,
});

describe("ConsentScreen en anglais", () => {
  it("affiche la demande, les boutons Allow et Refuse et une description de portée", () => {
    const html = render("ready");

    expect(html).toContain("Allow Claude to access Kessel?");
    expect(html).toContain("Name declared by the application, not verified by Kessel.");
    expect(html).toContain("This assistant will be able to");
    expect(html).toContain("Prepare drafts: proposals, time entries, invoices.");
    expect(html).toContain(">Allow<");
    expect(html).toContain(">Refuse<");
    expect(html).toContain("Owner");
  });

  it("dit explicitement ce que l'assistant ne pourra jamais faire", () => {
    const html = render("ready");

    expect(html).toContain("This assistant will never be able to");
    expect(html).toContain(
      "Issue, send, sign, delete or transmit a document to an approved e-invoicing platform: these actions stay in Kessel.",
    );
    expect(html).toContain("Go beyond your own rights.");
  });

  it("garde la lecture seule imposée explicite pour un lecteur", () => {
    const html = render("ready", { context: context({ role: "viewer" }) });

    expect(html).toContain("Your viewer role only allows reading.");
    expect(html).toContain("Read-only");
    expect(html).not.toContain("Prepare drafts");
  });

  it("rend le nom de l'application comme texte, sans balise", () => {
    const html = render("ready", { context: context({ clientName: "<img src=x onerror=1>" }) });

    expect(html).toContain("Allow &lt;img src=x onerror=1&gt; to access Kessel?");
    expect(html).not.toContain("<img");
  });

  it("traduit les écrans d'erreur et terminaux", () => {
    expect(render("invalid", { context: null })).toContain("Authorisation request invalid or expired.");
    expect(render("done-accepted")).toContain("Connection allowed");
    expect(render("done-refused")).toContain("Connection refused");
    expect(render("disabled", { context: context({ role: "member", mcpEnabled: false }) })).toContain(
      "The organisation owner has turned off AI assistant connections.",
    );
  });

  it("ne contient aucune lettre accentuée française dans les écrans principaux", () => {
    const states: ConsentState[] = ["ready", "submitting", "submit-error", "redirecting", "done-accepted", "done-refused", "disabled"];
    for (const state of states) {
      expect(render(state, { context: context({ clientName: "Claude", orgName: "Acme" }) })).not.toMatch(FRENCH_ACCENT);
    }
    expect(render("no-org", { context: null })).not.toMatch(FRENCH_ACCENT);
    expect(render("invalid", { context: null })).not.toMatch(FRENCH_ACCENT);
  });
});

describe("entité mcp-connection en anglais", () => {
  it("décrit les portées en anglais", () => {
    expect(consentRights("owner", true).readRight).toBe("Read the organisation's proposals, projects, invoices, time and profitability.");
    expect(consentRights("member", true).writeRights).toHaveLength(3);
    expect(NEVER_RIGHTS).toHaveLength(3);
    expect(roleLabel("member")).toBe("Member");
    expect(consentRights("owner", false).forcedReason).toBe("The application only asks for read access.");
  });

  it("libellés de la liste et du dialogue de révocation en anglais", () => {
    expect(rightsLabel(true)).toBe("Read-only");
    expect(rightsLabel(false)).toBe("Read and drafts");
    expect(userCellLabel(connection(), "u1")).toBe("Camille Durand (you)");
    expect(lastUsedLabel(null)).toBe("Never used");
    expect(revokeDialogBody(connection(), "u1")).toContain("with your account.");
    expect(revokeDialogBody(connection({ userId: "u2" }), "u1")).toContain("the account of Camille Durand.");
  });

  it("formate la date dans la langue active (mois en anglais)", () => {
    expect(formatConnectionDate("2026-11-12T14:05:00.000Z")).toMatch(/Nov/);
  });
});
