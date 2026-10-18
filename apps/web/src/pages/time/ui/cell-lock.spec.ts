import { describe, expect, it } from "vitest";
import { isCellLocked, nextCellLock } from "./cell-lock";

describe("nextCellLock", () => {
  it("commit verrouille depuis idle", () => {
    expect(nextCellLock("idle", "commit")).toBe("pending");
  });
  it("commit ne change rien si déjà verrouillé", () => {
    expect(nextCellLock("pending", "commit")).toBe("pending");
    expect(nextCellLock("syncing", "commit")).toBe("syncing");
  });
  it("success passe pending -> syncing", () => {
    expect(nextCellLock("pending", "success")).toBe("syncing");
  });
  it("error déverrouille immédiatement", () => {
    expect(nextCellLock("pending", "error")).toBe("idle");
    expect(nextCellLock("syncing", "error")).toBe("idle");
  });
  it("server-synced ne déverrouille pas une mutation en vol", () => {
    expect(nextCellLock("pending", "server-synced")).toBe("pending");
    expect(nextCellLock("syncing", "server-synced")).toBe("idle");
  });
  it("sync-timeout ne s'applique jamais pendant la mutation", () => {
    expect(nextCellLock("pending", "sync-timeout")).toBe("pending");
    expect(nextCellLock("syncing", "sync-timeout")).toBe("idle");
  });
  it("idle reste idle sur les événements de fin", () => {
    expect(nextCellLock("idle", "server-synced")).toBe("idle");
    expect(nextCellLock("idle", "sync-timeout")).toBe("idle");
  });
});

describe("isCellLocked", () => {
  it("seul idle est déverrouillé", () => {
    expect(isCellLocked("idle")).toBe(false);
    expect(isCellLocked("pending")).toBe(true);
    expect(isCellLocked("syncing")).toBe(true);
  });
});
