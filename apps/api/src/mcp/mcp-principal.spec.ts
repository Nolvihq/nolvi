import { describe, expect, it } from "vitest";
import { toMcpRole } from "./mcp-principal";

describe("toMcpRole : correspondance unique rôle Better Auth vers rôle MCP (05 IN-06)", () => {
  it("garde owner et viewer tels quels", () => {
    // Arrange / Act / Assert
    expect(toMcpRole("owner")).toBe("owner");
    expect(toMcpRole("viewer")).toBe("viewer");
  });

  it("ramène member, admin et toute valeur inconnue à member", () => {
    // Arrange / Act / Assert
    expect(toMcpRole("member")).toBe("member");
    expect(toMcpRole("admin")).toBe("member");
    expect(toMcpRole("")).toBe("member");
    expect(toMcpRole("OWNER")).toBe("member");
  });
});
