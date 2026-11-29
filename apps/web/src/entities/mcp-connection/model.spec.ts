import { describe, expect, it } from "vitest";
import type { McpConnectionDto } from "@kessel/shared";
import { assistantNameTitle, formatConnectionDate, lastUsedLabel, revokeDialogBody, rightsLabel, userCellLabel } from "./model";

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

// Même formateur que settings-api : la date affichée suit le fuseau du navigateur.
const expectedDate = (iso: string) =>
  new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));

describe("rightsLabel", () => {
  it("affiche « Lecture seule » pour une connexion en lecture seule", () => {
    expect(rightsLabel(true)).toBe("Lecture seule");
  });

  it("affiche « Lecture et brouillons » pour une connexion qui peut écrire des brouillons", () => {
    expect(rightsLabel(false)).toBe("Lecture et brouillons");
  });

  it("ne promet jamais d'émettre ni d'envoyer", () => {
    expect(rightsLabel(false)).not.toMatch(/émett|envoy|signe|supprim/i);
  });
});

describe("userCellLabel", () => {
  it("ajoute « (vous) » à la connexion de l'utilisateur courant", () => {
    expect(userCellLabel(connection(), "u1")).toBe("Camille Durand (vous)");
  });

  it("n'ajoute rien à la connexion d'un autre utilisateur", () => {
    expect(userCellLabel(connection({ userId: "u2" }), "u1")).toBe("Camille Durand");
  });
});

describe("lastUsedLabel", () => {
  it("affiche « Jamais utilisée » sans dernière utilisation", () => {
    expect(lastUsedLabel(null)).toBe("Jamais utilisée");
  });

  it("formate la date en fr-FR comme la page des clés API", () => {
    const iso = "2026-11-12T14:05:00.000Z";

    expect(lastUsedLabel(iso)).toBe(expectedDate(iso));
    expect(lastUsedLabel(iso)).toMatch(/2026/);
  });
});

describe("formatConnectionDate", () => {
  it("formate la date de connexion avec le même format fr-FR", () => {
    const iso = "2026-10-01T08:30:00.000Z";

    expect(formatConnectionDate(iso)).toBe(expectedDate(iso));
  });
});

describe("assistantNameTitle", () => {
  it("renvoie le nom complet assaini, sans la borne d'affichage de 60 caractères", () => {
    const title = assistantNameTitle(`${"a".repeat(150)}\u202E${"b".repeat(150)}`);

    expect(title).toBe("a".repeat(150) + "b".repeat(150));
  });

  it("renvoie un nom de repli pour un nom vide", () => {
    expect(assistantNameTitle("\u202E")).toBe("Une application inconnue");
  });
});

describe("revokeDialogBody", () => {
  it("connexion de l'utilisateur courant : le compte est « votre compte »", () => {
    expect(revokeDialogBody(connection(), "u1")).toBe(
      "Claude ne pourra plus accéder à Kessel avec votre compte. L'accès est coupé immédiatement. Les brouillons déjà créés sont conservés.",
    );
  });

  it("owner qui révoque la connexion d'un autre : le compte est celui de l'utilisateur", () => {
    expect(revokeDialogBody(connection({ userId: "u2", userLabel: "Alex Martin" }), "u1")).toBe(
      "Claude ne pourra plus accéder à Kessel avec le compte de Alex Martin. L'accès est coupé immédiatement. Les brouillons déjà créés sont conservés.",
    );
  });

  it("utilise le nom d'assistant assaini et borné", () => {
    const body = revokeDialogBody(connection({ clientName: `${"z".repeat(100)}\u202E` }), "u1");

    expect(body).not.toContain("\u202E");
    expect(body.startsWith(`${"z".repeat(59)}… ne pourra plus`)).toBe(true);
  });
});
