import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import { ExportRunner } from "./export-runner";

// Plafond dur d'une tâche (W11-49) : une tâche qui ne rend jamais la main ne gèle pas la file ni ne garde son
// identifiant dans `inFlight` (sinon les PENDING voisins seraient exclus à vie de la récupération).

const SHORT_CAP_MS = 40;
// Assez long pour qu'une tâche suivante encore en cours soit observée entre deux échéances.
const LONG_CAP_MS = 150;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function runnerWithCap(hardCapMs: number): ExportRunner {
  const runner = new ExportRunner();
  runner.limits.hardCapMs = hardCapMs;
  return runner;
}

describe("ExportRunner : plafond dur d'une tâche (W11-49)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("une tâche qui ne rend jamais la main : les suivantes s'exécutent et son id sort de inFlight", async () => {
    const runner = runnerWithCap(SHORT_CAP_MS);
    const ran: string[] = [];
    runner.enqueue({ id: "hung", run: () => new Promise<void>(() => undefined) });
    runner.enqueue({ id: "next-1", run: async () => void ran.push("next-1") });
    runner.enqueue({ id: "next-2", run: async () => void ran.push("next-2") });
    expect(runner.inFlightIds()).toEqual(["hung", "next-1", "next-2"]);

    await runner.onModuleDestroy();

    expect(ran).toEqual(["next-1", "next-2"]);
    expect(runner.inFlightIds()).toEqual([]);
  });

  it("à l'échéance, l'id sort de inFlight avant que les suivantes ne soient terminées", async () => {
    const runner = runnerWithCap(LONG_CAP_MS);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    runner.enqueue({ id: "hung", run: () => new Promise<void>(() => undefined) });
    runner.enqueue({ id: "slow", run: () => gate });

    await sleep(LONG_CAP_MS * 1.5);

    expect(runner.inFlightIds()).toEqual(["slow"]);
    release();
    await runner.onModuleDestroy();
    expect(runner.inFlightIds()).toEqual([]);
  });

  it("journalise l'id et le motif seulement", async () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const runner = runnerWithCap(SHORT_CAP_MS);
    runner.enqueue({ id: "hung-42", run: () => new Promise<void>(() => undefined) });

    await runner.onModuleDestroy();

    expect(error).toHaveBeenCalledTimes(1);
    const message = String(error.mock.calls[0]?.[0]);
    expect(message).toContain("hung-42");
    expect(message).toContain("plafond");
    expect(message).not.toContain("Error");
  });

  it("une tâche abandonnée qui échoue ensuite ne produit ni rejet non géré ni nouveau journal", async () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const runner = runnerWithCap(SHORT_CAP_MS);
    runner.enqueue({
      id: "late",
      run: async () => {
        await sleep(SHORT_CAP_MS * 3);
        throw new Error("donnée de l'org");
      },
    });

    await runner.onModuleDestroy();
    await sleep(SHORT_CAP_MS * 4);

    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).not.toContain("donnée de l'org");
  });

  it("une tâche abandonnée qui se termine ensuite ne retire pas l'id d'une relance de la même ligne", async () => {
    const runner = runnerWithCap(SHORT_CAP_MS);
    let finishAbandoned: () => void = () => undefined;
    runner.enqueue({ id: "same", run: () => new Promise<void>((resolve) => (finishAbandoned = resolve)) });
    await runner.onModuleDestroy();
    expect(runner.inFlightIds()).toEqual([]);

    let finishRerun: () => void = () => undefined;
    runner.enqueue({ id: "same", run: () => new Promise<void>((resolve) => (finishRerun = resolve)) });
    await sleep(0);
    finishAbandoned();
    await sleep(0);

    expect(runner.inFlightIds()).toEqual(["same"]);
    finishRerun();
    await runner.onModuleDestroy();
    expect(runner.inFlightIds()).toEqual([]);
  });

  it("une tâche qui se termine à temps annule son minuteur et n'est pas journalisée", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const runner = new ExportRunner();
    runner.enqueue({ id: "ok", run: async () => undefined });

    await vi.advanceTimersByTimeAsync(0);

    expect(vi.getTimerCount()).toBe(0);
    expect(error).not.toHaveBeenCalled();
    expect(runner.inFlightIds()).toEqual([]);
  });

  it("W12-WR03 : la promesse de enqueue se règle au plafond pour une tâche muette, à la fin pour une tâche qui échoue, jamais en rejet", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const runner = runnerWithCap(SHORT_CAP_MS);
    const settled: string[] = [];

    const hung = runner.enqueue({ id: "hung", run: () => new Promise<void>(() => undefined) }).then(() => settled.push("hung"));
    const failing = runner
      .enqueue({ id: "failing", run: () => Promise.reject(new Error("échec")) })
      .then(() => settled.push("failing"));
    await sleep(SHORT_CAP_MS / 2);
    expect(settled).toEqual([]);

    await Promise.all([hung, failing]);

    expect(settled).toEqual(["hung", "failing"]);
  });

  it("le plafond par défaut n'est pas inférieur au seuil de péremption", () => {
    expect(new ExportRunner().limits.hardCapMs).toBeGreaterThanOrEqual(15 * 60_000 + 5_000 + 30_000 + 60_000);
  });
});
