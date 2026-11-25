// fake-pa.adapter.ts : faux adaptateur PA déterministe et scriptable, pour le dev et les specs.
// Aucun réseau, aucune base. Les identifiants PA sont fake-1, fake-2, etc.

import type {
  LifecycleCode,
  PaConnectionTestResult,
  PaCredentials,
  PaEvent,
  PaEventPage,
  PaFetchResult,
  PaPort,
  PaSubmitInput,
  PaSubmitResult,
} from "./pa-port";

export interface FakePaScript {
  connection?: PaConnectionTestResult;
  events?: PaEvent[];
}

const DEFAULT_CONNECTION: PaConnectionTestResult = { ok: true, env: "sandbox", companySiren: "123456789" };

// Événements consécutifs ; dates ISO fixes dérivées de l'identifiant (déterministe, borné à deux chiffres).
export function fakeLifecycleEvents(
  paInvoiceId: string,
  codes: (LifecycleCode | "PLATFORM_REJECTED")[],
  startId = 1,
): PaEvent[] {
  return codes.map((code, index) => {
    const id = startId + index;
    const base = {
      paEventId: String(id),
      paInvoiceId,
      occurredAt: `2026-11-26T10:00:${String(id % 100).padStart(2, "0")}Z`,
      reason: null,
    };
    if (code === "PLATFORM_REJECTED") {
      return { ...base, kind: "PLATFORM_REJECTED", lifecycleCode: null, rawCode: "api:rejected" };
    }
    return { ...base, kind: "LIFECYCLE", lifecycleCode: code, rawCode: `fr:${code}` };
  });
}

function compareEventIds(a: PaEvent, b: PaEvent): number {
  const diff = BigInt(a.paEventId) - BigInt(b.paEventId);
  return diff < 0n ? -1 : diff > 0n ? 1 : 0;
}

export class FakePaAdapter implements PaPort {
  readonly calls: { submit: PaSubmitInput[]; findSubmitted: string[]; listEvents: (string | null)[] } = {
    submit: [],
    findSubmitted: [],
    listEvents: [],
  };

  private readonly connection: PaConnectionTestResult;
  private readonly events: PaEvent[];
  private submitCount = 0;

  constructor(script: FakePaScript = {}) {
    this.connection = script.connection ?? DEFAULT_CONNECTION;
    this.events = [...(script.events ?? [])];
  }

  push(...events: PaEvent[]): void {
    this.events.push(...events);
  }

  async testConnection(_creds: PaCredentials): Promise<PaConnectionTestResult> {
    return this.connection;
  }

  async submit(_creds: PaCredentials, input: PaSubmitInput): Promise<PaSubmitResult> {
    this.calls.submit.push(input);
    this.submitCount += 1;
    const paInvoiceId = `fake-${this.submitCount}`;
    return {
      kind: "ACCEPTED",
      paInvoiceId,
      events: this.events.filter((event) => event.paInvoiceId === paInvoiceId).sort(compareEventIds),
    };
  }

  async findSubmitted(
    _creds: PaCredentials,
    query: { externalId: string; notBefore: Date },
  ): Promise<PaFetchResult<{ paInvoiceId: string } | null>> {
    this.calls.findSubmitted.push(query.externalId);
    return { kind: "OK", value: null };
  }

  async listEvents(
    _creds: PaCredentials,
    query: { afterCursor: string | null; limit: number },
  ): Promise<PaFetchResult<PaEventPage>> {
    this.calls.listEvents.push(query.afterCursor);
    const after = query.afterCursor === null ? 0n : BigInt(query.afterCursor);
    const pending = this.events.filter((event) => BigInt(event.paEventId) > after).sort(compareEventIds);
    const page = pending.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      kind: "OK",
      value: {
        events: page,
        lastCursor: last ? last.paEventId : query.afterCursor,
        hasMore: pending.length > page.length,
      },
    };
  }

  async listInvoiceEvents(_creds: PaCredentials, paInvoiceId: string): Promise<PaFetchResult<PaEvent[]>> {
    return {
      kind: "OK",
      value: this.events.filter((event) => event.paInvoiceId === paInvoiceId).sort(compareEventIds),
    };
  }
}
