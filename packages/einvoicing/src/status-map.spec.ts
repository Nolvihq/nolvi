import { describe, expect, it } from "vitest";
import { PA_REASON_MAX_LENGTH, boundPaReason, LIFECYCLE_CODES } from "./pa-port";
import type { LifecycleCode } from "./pa-port";
import { applyEvent, applyEvents, isTerminalTransmissionStatus } from "./status-map";
import type { TransmissionCoarseStatus, TransmissionState } from "./status-map";
import { fakeLifecycleEvents } from "./fake-pa.adapter";

const lifecycle = (lifecycleCode: LifecycleCode) => ({ kind: "LIFECYCLE" as const, lifecycleCode });
const submitted: TransmissionState = { status: "SUBMITTED", lifecycleCode: null };

describe("applyEvent depuis SUBMITTED", () => {
  it.each([
    ["200", "DEPOSITED"],
    ["201", "DEPOSITED"],
    ["213", "REJECTED"],
    ["210", "REFUSED"],
  ] as const)("le code %s donne %s avec ce code", (code, status) => {
    expect(applyEvent(submitted, lifecycle(code))).toEqual({ status, lifecycleCode: code });
  });

  it("un rejet de plateforme donne REJECTED et garde le lifecycleCode", () => {
    expect(applyEvent(submitted, { kind: "PLATFORM_REJECTED", lifecycleCode: null })).toEqual({
      status: "REJECTED",
      lifecycleCode: null,
    });
  });

  it("un événement OTHER ne change rien", () => {
    expect(applyEvent(submitted, { kind: "OTHER", lifecycleCode: null })).toEqual(submitted);
  });

  it("un code de cycle de vie absent ne change rien et ne lève pas", () => {
    expect(applyEvent(submitted, { kind: "LIFECYCLE", lifecycleCode: null })).toEqual(submitted);
  });

  it("tout code connu de 200 à 212 hors 210 dépose la facture", () => {
    for (const code of LIFECYCLE_CODES.filter((c) => c !== "210" && c !== "213")) {
      expect(applyEvent(submitted, lifecycle(code)).status).toBe("DEPOSITED");
    }
  });
});

describe("applyEvent depuis DEPOSITED", () => {
  const deposited: TransmissionState = { status: "DEPOSITED", lifecycleCode: "205" };

  it("un code ultérieur met à jour le code et reste DEPOSITED", () => {
    expect(applyEvent(deposited, lifecycle("212"))).toEqual({ status: "DEPOSITED", lifecycleCode: "212" });
  });

  it("un refus tardif reste possible", () => {
    expect(applyEvent(deposited, lifecycle("210"))).toEqual({ status: "REFUSED", lifecycleCode: "210" });
  });

  it("aucun événement ne ramène à SUBMITTED", () => {
    for (const code of LIFECYCLE_CODES) {
      expect(applyEvent(deposited, lifecycle(code)).status).not.toBe("SUBMITTED");
    }
    expect(applyEvent(deposited, { kind: "OTHER", lifecycleCode: null }).status).toBe("DEPOSITED");
  });
});

describe("applyEvent depuis un statut terminal", () => {
  const terminals: TransmissionCoarseStatus[] = ["REJECTED", "REFUSED", "FAILED", "NOT_APPLICABLE"];

  it.each(terminals)("%s ne change jamais, quel que soit l'événement", (status) => {
    const state: TransmissionState = { status, lifecycleCode: "213" };

    for (const code of LIFECYCLE_CODES) {
      expect(applyEvent(state, lifecycle(code))).toEqual(state);
    }
    expect(applyEvent(state, { kind: "PLATFORM_REJECTED", lifecycleCode: null })).toEqual(state);
    expect(applyEvent(state, { kind: "OTHER", lifecycleCode: null })).toEqual(state);
  });
});

describe("applyEvent depuis PENDING ou SUBMITTING", () => {
  it.each(["PENDING", "SUBMITTING"] as const)("200 depuis %s donne DEPOSITED", (status) => {
    expect(applyEvent({ status, lifecycleCode: null }, lifecycle("200"))).toEqual({
      status: "DEPOSITED",
      lifecycleCode: "200",
    });
  });
});

describe("isTerminalTransmissionStatus", () => {
  it("est vrai pour REJECTED, REFUSED, FAILED et NOT_APPLICABLE seulement", () => {
    expect(isTerminalTransmissionStatus("REJECTED")).toBe(true);
    expect(isTerminalTransmissionStatus("REFUSED")).toBe(true);
    expect(isTerminalTransmissionStatus("FAILED")).toBe(true);
    expect(isTerminalTransmissionStatus("NOT_APPLICABLE")).toBe(true);
    expect(isTerminalTransmissionStatus("PENDING")).toBe(false);
    expect(isTerminalTransmissionStatus("SUBMITTING")).toBe(false);
    expect(isTerminalTransmissionStatus("SUBMITTED")).toBe(false);
    expect(isTerminalTransmissionStatus("DEPOSITED")).toBe(false);
  });
});

describe("applyEvents", () => {
  it("trie par identifiant numérique : 10 vient après 9", () => {
    const [nine, ten] = [
      { ...fakeLifecycleEvents("p", ["200"], 9)[0]! },
      { ...fakeLifecycleEvents("p", ["210"], 10)[0]! },
    ];

    // 210 (id 10) arrive en dernier : l'ordre lexicographique ("10" < "9") donnerait DEPOSITED à tort.
    expect(applyEvents(submitted, [ten!, nine!])).toEqual({ status: "REFUSED", lifecycleCode: "210" });
  });

  it("renvoie l'état d'entrée pour une liste vide", () => {
    expect(applyEvents(submitted, [])).toBe(submitted);
  });

  it("ne mute pas le tableau d'entrée", () => {
    const events = fakeLifecycleEvents("p", ["201", "200"], 5).reverse();
    const before = events.map((e) => e.paEventId);

    applyEvents(submitted, events);

    expect(events.map((e) => e.paEventId)).toEqual(before);
  });
});

describe("boundPaReason", () => {
  it("tronque à 500 caractères", () => {
    expect(boundPaReason("a".repeat(600))).toHaveLength(PA_REASON_MAX_LENGTH);
  });

  it("compte des points de code, sans couper un caractère hors plan de base", () => {
    const bounded = boundPaReason("😀".repeat(600));

    expect(Array.from(bounded ?? "")).toHaveLength(PA_REASON_MAX_LENGTH);
  });

  it("renvoie null pour une chaîne blanche, null ou undefined", () => {
    expect(boundPaReason("   ")).toBeNull();
    expect(boundPaReason(null)).toBeNull();
    expect(boundPaReason(undefined)).toBeNull();
  });

  it("retire les espaces de bord", () => {
    expect(boundPaReason("  motif  ")).toBe("motif");
  });
});
