// fake-pa.adapter.ts : faux adaptateur PA déterministe et scriptable, pour le dev et les specs.
// Aucun réseau, aucune base. Les identifiants PA sont fake-1, fake-2, etc.
//
// Scripts : submitResults consommés dans l'ordre puis ACCEPTED par défaut ; FAKE_LOST_RESPONSE simule une
// réponse perdue (la PA a accepté l'envoi mais l'appelant reçoit une erreur) ; une connexion
// { ok: false, code: "INVALID_CREDENTIALS" } fait répondre AUTH_FAILED à tous les appels.
// collectionResults suit la même règle pour sendCollection ; FAKE_LOST_RESPONSE y enregistre l'écho 212 dans la liste
// d'événements (visible de listEvents et listInvoiceEvents) puis lève, comme une réponse perdue après enregistrement.

import type {
  LifecycleCode,
  PaCapabilities,
  PaCollectionInput,
  PaCollectionResult,
  PaConnectionTestResult,
  PaCredentials,
  PaEvent,
  PaEventPage,
  PaFetchResult,
  PaPort,
  PaSubmitInput,
  PaSubmitResult,
} from "./pa-port";

export const FAKE_LOST_RESPONSE = "LOST_RESPONSE" as const;

export interface FakePaScript {
  connection?: PaConnectionTestResult;
  submitResults?: (PaSubmitResult | typeof FAKE_LOST_RESPONSE)[];
  events?: PaEvent[];
  acceptedExternalIds?: Record<string, string>;
  collectionResults?: (PaCollectionResult | typeof FAKE_LOST_RESPONSE)[];
  capabilities?: PaCapabilities;
}

const DEFAULT_CAPABILITIES: PaCapabilities = { b2g: false };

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
  readonly calls: {
    submit: PaSubmitInput[];
    findSubmitted: string[];
    listEvents: (string | null)[];
    sendCollection: PaCollectionInput[];
  } = {
    submit: [],
    findSubmitted: [],
    listEvents: [],
    sendCollection: [],
  };

  capabilities: PaCapabilities;

  private readonly connection: PaConnectionTestResult;
  private readonly events: PaEvent[];
  private readonly acceptedExternalIds: Record<string, string>;
  private submitResults: (PaSubmitResult | typeof FAKE_LOST_RESPONSE)[];
  private collectionResults: (PaCollectionResult | typeof FAKE_LOST_RESPONSE)[];
  private submitCount = 0;
  private collectionCount = 0;

  constructor(script: FakePaScript = {}) {
    this.connection = script.connection ?? DEFAULT_CONNECTION;
    this.events = [...(script.events ?? [])];
    this.acceptedExternalIds = { ...(script.acceptedExternalIds ?? {}) };
    this.submitResults = [...(script.submitResults ?? [])];
    this.collectionResults = [...(script.collectionResults ?? [])];
    this.capabilities = script.capabilities ?? DEFAULT_CAPABILITIES;
  }

  push(...events: PaEvent[]): void {
    this.events.push(...events);
  }

  setSubmitResults(results: (PaSubmitResult | typeof FAKE_LOST_RESPONSE)[]): void {
    this.submitResults = [...results];
  }

  setCollectionResults(results: (PaCollectionResult | typeof FAKE_LOST_RESPONSE)[]): void {
    this.collectionResults = [...results];
  }

  setCapabilities(capabilities: PaCapabilities): void {
    this.capabilities = capabilities;
  }

  private get isAuthRejected(): boolean {
    return !this.connection.ok && this.connection.code === "INVALID_CREDENTIALS";
  }

  async testConnection(_creds: PaCredentials): Promise<PaConnectionTestResult> {
    return this.connection;
  }

  async submit(_creds: PaCredentials, input: PaSubmitInput): Promise<PaSubmitResult> {
    this.calls.submit.push(input);
    if (this.isAuthRejected) return { kind: "AUTH_FAILED" };

    const scripted = this.submitResults.shift();
    if (scripted !== undefined && scripted !== FAKE_LOST_RESPONSE) return scripted;

    this.submitCount += 1;
    const paInvoiceId = `fake-${this.submitCount}`;
    if (scripted === FAKE_LOST_RESPONSE) {
      this.acceptedExternalIds[input.externalId] = paInvoiceId;
      throw new Error("fake PA: response lost");
    }
    return { kind: "ACCEPTED", paInvoiceId, events: this.eventsOf(paInvoiceId) };
  }

  async findSubmitted(
    _creds: PaCredentials,
    query: { externalId: string; notBefore: Date },
  ): Promise<PaFetchResult<{ paInvoiceId: string } | null>> {
    this.calls.findSubmitted.push(query.externalId);
    if (this.isAuthRejected) return { kind: "AUTH_FAILED" };

    const paInvoiceId = this.acceptedExternalIds[query.externalId];
    return { kind: "OK", value: paInvoiceId === undefined ? null : { paInvoiceId } };
  }

  async listEvents(
    _creds: PaCredentials,
    query: { afterCursor: string | null; limit: number },
  ): Promise<PaFetchResult<PaEventPage>> {
    this.calls.listEvents.push(query.afterCursor);
    if (this.isAuthRejected) return { kind: "AUTH_FAILED" };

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
    if (this.isAuthRejected) return { kind: "AUTH_FAILED" };
    return { kind: "OK", value: this.eventsOf(paInvoiceId) };
  }

  async sendCollection(_creds: PaCredentials, input: PaCollectionInput): Promise<PaCollectionResult> {
    this.calls.sendCollection.push(input);
    if (this.isAuthRejected) return { kind: "AUTH_FAILED" };

    const scripted = this.collectionResults.shift();
    if (scripted !== undefined && scripted !== FAKE_LOST_RESPONSE) return scripted;

    this.collectionCount += 1;
    if (scripted === FAKE_LOST_RESPONSE) {
      // L'avis est enregistré côté PA : l'écho 212 porte un identifiant au-dessus de tous ceux déjà connus.
      const nextId = this.events.reduce((max, event) => Math.max(max, Number(event.paEventId)), 0) + 1;
      this.events.push(...fakeLifecycleEvents(input.paInvoiceId, ["212"], nextId));
      throw new Error("fake PA: response lost");
    }
    return { kind: "ACCEPTED", paEventId: `fake-collection-${this.collectionCount}` };
  }

  private eventsOf(paInvoiceId: string): PaEvent[] {
    return this.events.filter((event) => event.paInvoiceId === paInvoiceId).sort(compareEventIds);
  }
}
