// Verrou d'une cellule de grille, lié au cycle de vie de la mutation (WR-01).
// Le repli temporisé n'est armé qu'en "syncing" (mutation réussie, données serveur pas encore revenues) :
// pendant "pending" aucun timer ne peut déverrouiller, sinon un blur relancerait une création en double.

export type CellLock = "idle" | "pending" | "syncing";
export type CellLockEvent = "commit" | "success" | "error" | "server-synced" | "sync-timeout";

export function nextCellLock(lock: CellLock, event: CellLockEvent): CellLock {
  switch (event) {
    case "commit":
      return lock === "idle" ? "pending" : lock;
    case "success":
      return lock === "pending" ? "syncing" : lock;
    case "error":
      return "idle";
    case "server-synced":
    case "sync-timeout":
      return lock === "syncing" ? "idle" : lock;
  }
}

export function isCellLocked(lock: CellLock): boolean {
  return lock !== "idle";
}
