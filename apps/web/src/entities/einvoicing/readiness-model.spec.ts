import { describe, expect, it } from "vitest";
import type { EInvoicingReadinessDto } from "@kessel/shared";
import {
  clientsBlockState,
  compactTodoItems,
  connectionBlockView,
  countdownView,
  daysUntilDeadline,
  invoiceCountRows,
  invoicesBlockState,
  providerLabel,
  readinessOverall,
} from "./readiness-model";

// Fonctions pures de l'état de préparation (07-UI-SPEC S2, S3). Le serveur fournit le DTO : on teste la mise en forme.

type Connection = EInvoicingReadinessDto["connection"];
type Invoices = EInvoicingReadinessDto["invoices"];

const connection = (overrides: Partial<Connection> = {}): Connection => ({
  state: "connected",
  provider: "SUPER_PDP",
  env: "production",
  lastTestAt: "2026-11-26T09:30:00.000Z",
  lastTestOk: true,
  ready: true,
  ...overrides,
});

const invoices = (counts: Partial<Invoices["counts"]> = {}, total = 0): Invoices => ({
  total,
  counts: { waiting: 0, tracked: 0, collected: 0, rejected: 0, failed: 0, ...counts },
  latestErrors: [],
});

describe("daysUntilDeadline : jours calendaires Europe/Paris", () => {
  it("le 26 novembre 2026 à midi UTC, il reste 279 jours", () => {
    expect(daysUntilDeadline(new Date("2026-11-26T12:00:00Z"))).toBe(279);
  });

  it("le 31 août 2027 à 23h30 UTC, c'est déjà le 1er septembre à Paris : 0", () => {
    expect(daysUntilDeadline(new Date("2027-08-31T23:30:00Z"))).toBe(0);
  });

  it("le 31 août 2027 à 21h30 UTC (23h30 à Paris), il reste 1 jour", () => {
    expect(daysUntilDeadline(new Date("2027-08-31T21:30:00Z"))).toBe(1);
  });

  it("le 2 septembre 2027, le résultat est négatif", () => {
    expect(daysUntilDeadline(new Date("2027-09-02T10:00:00Z"))).toBe(-1);
  });
});

describe("countdownView", () => {
  it("positif : futur avec le nombre de jours", () => {
    expect(countdownView(279)).toEqual({ kind: "future", days: 279 });
  });

  it("zéro : aujourd'hui", () => {
    expect(countdownView(0)).toEqual({ kind: "today" });
  });

  it("négatif : passée", () => {
    expect(countdownView(-1)).toEqual({ kind: "passed" });
  });
});

describe("readinessOverall : lit le verdict du serveur", () => {
  it("rend le champ tel quel, sans le déduire des blocs", () => {
    expect(readinessOverall({ overall: "ready" })).toBe("ready");
    expect(readinessOverall({ overall: "todo" })).toBe("todo");
  });
});

describe("connectionBlockView : variantes du bloc connexion", () => {
  it("aucune plateforme : à faire avec le lien de connexion", () => {
    expect(connectionBlockView(connection({ state: "none", env: null, lastTestAt: null, lastTestOk: null, ready: false }))).toEqual({
      state: "todo",
      messageKey: "einvoicing:readiness.connection.none",
      linkKey: "einvoicing:readiness.connection.link_connect",
    });
  });

  it("identifiants refusés : à faire avec le lien de rétablissement", () => {
    expect(connectionBlockView(connection({ state: "blocked", ready: false }))).toEqual({
      state: "todo",
      messageKey: "einvoicing:readiness.connection.blocked",
      linkKey: "einvoicing:readiness.connection.link_fix",
    });
  });

  it("connectée en bac à sable : à faire, phrase du bac à sable", () => {
    const view = connectionBlockView(connection({ env: "sandbox", ready: false }));

    expect(view.state).toBe("todo");
    expect(view.messageKey).toBe("einvoicing:readiness.connection.sandbox");
    expect(view.linkKey).toBe("einvoicing:readiness.connection.link_fix");
  });

  it("production, dernier test échoué : à faire, phrase de l'échec", () => {
    const view = connectionBlockView(connection({ lastTestOk: false, ready: false }));

    expect(view.state).toBe("todo");
    expect(view.messageKey).toBe("einvoicing:readiness.connection.last_failed");
  });

  it("production, dernier test réussi : fait, aucun lien", () => {
    expect(connectionBlockView(connection())).toEqual({
      state: "done",
      messageKey: "einvoicing:readiness.connection.ok",
      linkKey: null,
    });
  });
});

describe("invoiceCountRows", () => {
  it("écarte les comptes nuls", () => {
    expect(invoiceCountRows(invoices({ collected: 2 }, 2)).map((row) => row.group)).toEqual(["collected"]);
  });

  it("garde l'ordre en attente, suivies, encaissées, rejetées, non envoyées avec les teintes de la table", () => {
    const rows = invoiceCountRows(invoices({ failed: 1, rejected: 2, collected: 3, tracked: 4, waiting: 5 }, 15));

    expect(rows.map((row) => [row.group, row.hue, row.count])).toEqual([
      ["waiting", "progress", 5],
      ["tracked", "info", 4],
      ["collected", "success", 3],
      ["rejected", "failure", 2],
      ["failed", "attention", 1],
    ]);
  });

  it("aucune facture : aucune ligne", () => {
    expect(invoiceCountRows(invoices())).toEqual([]);
  });
});

describe("états des blocs factures et clients", () => {
  it("factures : info à zéro facture, à faire avec un rejet ou un envoi manqué, sinon fait", () => {
    expect(invoicesBlockState(invoices())).toBe("info");
    expect(invoicesBlockState(invoices({ rejected: 1 }, 1))).toBe("todo");
    expect(invoicesBlockState(invoices({ failed: 1 }, 1))).toBe("todo");
    expect(invoicesBlockState(invoices({ collected: 1 }, 1))).toBe("done");
  });

  it("clients : à faire avec un client français sans SIREN, les entités publiques seules restent fait", () => {
    expect(clientsBlockState({ frenchWithoutSiren: 2, publicEntities: 0 })).toBe("todo");
    expect(clientsBlockState({ frenchWithoutSiren: 0, publicEntities: 3 })).toBe("done");
  });
});

describe("providerLabel", () => {
  it("nom de marque de SUPER PDP, y compris sans ligne de connexion", () => {
    expect(providerLabel("SUPER_PDP")).toBe("SUPER PDP");
    expect(providerLabel(null)).toBe("SUPER PDP");
  });
});

describe("compactTodoItems : lignes ouvertes de la carte d'accueil", () => {
  const dto = (overrides: Partial<EInvoicingReadinessDto> = {}): EInvoicingReadinessDto => ({
    overall: "ready",
    legal: { state: "done", missing: [] },
    connection: connection(),
    invoices: invoices(),
    clients: { frenchWithoutSiren: 0, publicEntities: 0 },
    ...overrides,
  });

  it("tout est fait : aucune ligne", () => {
    expect(compactTodoItems(dto())).toEqual([]);
  });

  it("garde l'ordre identité, connexion, factures, clients avec les nombres", () => {
    const items = compactTodoItems(
      dto({
        legal: { state: "todo", missing: [{ scope: "seller", field: "siret", kind: "missing" }] },
        connection: connection({ state: "none", env: null, ready: false }),
        invoices: invoices({ rejected: 2, failed: 1, collected: 4 }, 7),
        clients: { frenchWithoutSiren: 3, publicEntities: 1 },
      }),
    );

    expect(items.map((item) => [item.id, item.textKey, item.count])).toEqual([
      ["legal", "einvoicing:dashboard.todo.legal", 1],
      ["connection", "einvoicing:dashboard.todo.connection_none", null],
      ["invoices", "einvoicing:dashboard.todo.invoices", 3],
      ["clients", "einvoicing:dashboard.todo.clients", 3],
    ]);
  });

  it("connexion refusée ou dernier test échoué : à rétablir ; bac à sable : phrase du bac à sable", () => {
    const key = (overrides: Partial<Connection>) =>
      compactTodoItems(dto({ connection: connection({ ready: false, ...overrides }) }))[0]?.textKey;

    expect(key({ state: "blocked" })).toBe("einvoicing:dashboard.todo.connection_blocked");
    expect(key({ lastTestOk: false })).toBe("einvoicing:dashboard.todo.connection_blocked");
    expect(key({ env: "sandbox" })).toBe("einvoicing:dashboard.todo.connection_sandbox");
  });

  it("des factures seulement rejetées ou non envoyées comptent, pas les factures en cours", () => {
    expect(compactTodoItems(dto({ invoices: invoices({ waiting: 5, tracked: 2 }, 7) }))).toEqual([]);
  });
});
