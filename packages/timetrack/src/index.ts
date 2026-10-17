// @kessel/timetrack — SEUL point d'export public du domaine timetrack.
// Frontière posée (FOUND-05).
export const TIMETRACK_MODULE = { name: "timetrack" } as const;

// TimetrackService : CRUD TimeEntry scopé org (forOrg) + snapshot atomique du taux (TIME-01/TIME-04).
export { TimetrackService } from "./timetrack.service";

// TimerService : chrono persisté (TIME-02) — TimerSession + création de saisie via createWithin.
export { TimerService } from "./timer.service";
