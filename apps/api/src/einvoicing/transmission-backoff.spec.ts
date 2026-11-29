import { describe, expect, it } from "vitest";
import { MAX_SUBMIT_ATTEMPTS, SUBMIT_BACKOFF_MS, nextAttemptDelayMs } from "./transmission-backoff";

describe("palier de nouvel essai", () => {
  it.each([
    [0, 60_000],
    [1, 60_000],
    [2, 300_000],
    [3, 1_800_000],
    [4, 7_200_000],
    [5, 21_600_000],
    [6, 86_400_000],
    [7, 86_400_000],
    [20, 86_400_000],
  ])("%i essai(s) fait(s) : attente de %i ms", (attempts, expected) => {
    expect(nextAttemptDelayMs(attempts)).toBe(expected);
  });

  it("les paliers croissent et le plafond d'essais dépasse le nombre de paliers", () => {
    const sorted = [...SUBMIT_BACKOFF_MS].sort((a, b) => a - b);
    expect([...SUBMIT_BACKOFF_MS]).toEqual(sorted);
    expect(MAX_SUBMIT_ATTEMPTS).toBe(8);
  });
});
