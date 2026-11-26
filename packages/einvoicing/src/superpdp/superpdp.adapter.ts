import { createHash } from "node:crypto";
import type {
  PaCapabilities,
  PaCollectionInput,
  PaCollectionResult,
  PaConnectionTestResult,
  PaCredentials,
  PaEventPage,
  PaEvent,
  PaFetchResult,
  PaPort,
  PaSubmitInput,
  PaSubmitResult,
} from "../pa-port";
import type { z } from "zod";
import { toPaEvent, toTolerantPaEvents } from "./superpdp-events";
import {
  company,
  eventListEnvelope,
  httpKo,
  invoice,
  invoiceOverviewList,
  paEventSchema,
  tokenResponse,
} from "./superpdp.schemas";

// URL de base CONSTANTE : jamais une saisie utilisateur (anti-SSRF, T-06-531). Bac à sable et production partagent
// le même hôte, c'est la clé d'API qui décide (company.env).
export const SUPER_PDP_BASE_URL = "https://api.superpdp.tech";

const REQUEST_TIMEOUT_MS = 30_000;
// La doc annonce 30 minutes ("mais nous pourrions changer cette constante") : repli prudent à 25 minutes.
const DEFAULT_TOKEN_LIFETIME_SECONDS = 25 * 60;
const TOKEN_EXPIRY_MARGIN_MS = 60_000;
// Plafond de lecture d'un corps de réponse : une réponse de tiers ne doit pas pouvoir saturer la mémoire.
const MAX_BODY_CHARS = 10_000_000;

// Récupération par external_id : pages de 100, au plus 10 pages (borne dure), marge de 5 minutes sur notBefore.
const LOOKUP_PAGE_SIZE = 100;
const LOOKUP_MAX_PAGES = 10;
const LOOKUP_CLOCK_MARGIN_MS = 5 * 60_000;
const MAX_EVENTS_PAGE_SIZE = 1000;
const DECIMAL_ID_PATTERN = /^\d+$/;

interface CachedToken {
  token: string;
  expiresAt: number;
  // Empreinte du secret : un secret changé (rotation, test avec une mauvaise saisie) ne doit pas être
  // validé par un jeton obtenu avec l'ancien. Seule l'empreinte est gardée, jamais le secret.
  secretDigest: string;
}

type TokenOutcome =
  | { kind: "TOKEN"; token: string }
  | { kind: "REJECTED" }
  | { kind: "FAILURE"; code: string; transient: boolean };

// Résultat d'un appel authentifié. Aucun message d'erreur de la PA, aucun jeton, aucun en-tête n'y figure.
type SendOutcome =
  | { kind: "AUTH_FAILED" }
  | { kind: "TRANSPORT"; code: string; transient: boolean }
  | { kind: "RESPONSE"; status: number; json: unknown };

interface SendInit {
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: Uint8Array | string;
}

export interface SuperPdpAdapterOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
}

function digestOf(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

// Erreur réseau ou délai dépassé, sans lire le texte de l'erreur (il pourrait citer l'URL ou un en-tête).
function transportCode(error: unknown): "TIMEOUT" | "NETWORK" {
  const name = error instanceof Error ? error.name : "";
  return name === "TimeoutError" || name === "AbortError" ? "TIMEOUT" : "NETWORK";
}

function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

// 408 (délai côté serveur) est aussi transitoire : seul 4xx hors 401/403/429/408 est un refus définitif.
function isRetryableStatus(status: number): boolean {
  return status === 408 || isTransientStatus(status);
}

// Code de refus : `code` de http_ko s'il est lisible, sinon le statut HTTP. Le `message` de la PA n'est jamais lu.
function refusalCode(status: number, json: unknown): string {
  const parsed = httpKo.safeParse(json);
  return parsed.success && parsed.data.code !== undefined ? String(parsed.data.code) : String(status);
}

function clampLimit(limit: number): number {
  return Math.min(MAX_EVENTS_PAGE_SIZE, Math.max(1, Math.trunc(limit)));
}

export class SuperPdpAdapter implements PaPort {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  // Jetons en mémoire seulement, par clientId : jamais persistés.
  private readonly tokens = new Map<string, CachedToken>();

  // La spec épinglée dit de processing_rule : "Only B2B, B2C and B2BInt are handled" : la PA ne traite pas le B2G
  // au 2026-11-26. Passer à true le jour où elle l'accepte suffit à ouvrir l'aiguillage Chorus Pro (D-14).
  readonly capabilities: PaCapabilities = { b2g: false };

  constructor(options: SuperPdpAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async testConnection(creds: PaCredentials): Promise<PaConnectionTestResult> {
    const outcome = await this.send(creds, "/v1.beta/companies/me", { method: "GET" });
    if (outcome.kind === "AUTH_FAILED") return { ok: false, code: "INVALID_CREDENTIALS" };
    if (outcome.kind === "TRANSPORT") return { ok: false, code: outcome.transient ? "UNAVAILABLE" : "UNKNOWN" };
    if (isTransientStatus(outcome.status)) return { ok: false, code: "UNAVAILABLE" };
    if (outcome.status < 200 || outcome.status >= 300) return { ok: false, code: "UNKNOWN" };

    const parsed = company.safeParse(outcome.json);
    if (!parsed.success) return { ok: false, code: "UNKNOWN" };
    if (parsed.data.number_scheme !== "fr_siren") return { ok: false, code: "UNSUPPORTED_COMPANY" };
    if (!/^\d{9}$/.test(parsed.data.number)) return { ok: false, code: "UNKNOWN" };
    return { ok: true, env: parsed.data.env, companySiren: parsed.data.number };
  }

  async submit(creds: PaCredentials, input: PaSubmitInput): Promise<PaSubmitResult> {
    // processing_rule explicite (B2B par défaut) : si la PA classe le document autrement elle échoue bruyamment
    // au lieu de changer de régime.
    const params = new URLSearchParams({ external_id: input.externalId, processing_rule: input.processingRule ?? "B2B" });
    const outcome = await this.send(creds, `/v1.beta/invoices?${params.toString()}`, {
      method: "POST",
      headers: { "Content-Type": "application/pdf" },
      body: input.bytes,
    });
    if (outcome.kind === "AUTH_FAILED") return { kind: "AUTH_FAILED" };
    if (outcome.kind === "TRANSPORT") return { kind: "RETRYABLE", code: outcome.code };

    if (outcome.status >= 200 && outcome.status < 300) {
      // Corps illisible : le fichier a peut-être été accepté, donc jamais REFUSED (la reprise passe par findSubmitted).
      const parsed = invoice.safeParse(outcome.json);
      if (!parsed.success) return { kind: "RETRYABLE", code: "MALFORMED" };
      return {
        kind: "ACCEPTED",
        paInvoiceId: String(parsed.data.id),
        events: (parsed.data.events ?? []).map(toPaEvent),
      };
    }
    if (isRetryableStatus(outcome.status)) return { kind: "RETRYABLE", code: String(outcome.status) };
    if (outcome.status >= 400 && outcome.status < 500) {
      return { kind: "REFUSED", code: refusalCode(outcome.status, outcome.json) };
    }
    return { kind: "RETRYABLE", code: String(outcome.status) };
  }

  // Pousse l'événement 212 "Encaissée". Détails toujours explicites, un reported_data par taux de TVA : le défaut de
  // la PA (total de la facture) ne satisfait pas DGFiP G7.45 (REJ_ENCAISSEMENT). `details[].amounts` est déprécié.
  async sendCollection(creds: PaCredentials, input: PaCollectionInput): Promise<PaCollectionResult> {
    if (!DECIMAL_ID_PATTERN.test(input.paInvoiceId)) throw new Error("identifiant de facture PA invalide");
    const body = {
      invoice_id: Number(input.paInvoiceId),
      status_code: "fr:212",
      details: [
        {
          reported_data: input.amounts.map((entry) => ({
            amount: entry.amount,
            currency_code: input.currency,
            type_code: "MEN",
            value_percent: entry.vatRatePercent,
            date: input.paidOn,
          })),
        },
      ],
    };
    const outcome = await this.send(creds, "/v1.beta/invoice_events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (outcome.kind === "AUTH_FAILED") return { kind: "AUTH_FAILED" };
    if (outcome.kind === "TRANSPORT") return { kind: "RETRYABLE", code: outcome.code };

    if (outcome.status >= 200 && outcome.status < 300) {
      // Corps illisible : l'avis a peut-être été enregistré, donc jamais REFUSED (la reprise passe par listInvoiceEvents).
      const parsed = paEventSchema.safeParse(outcome.json);
      if (!parsed.success) return { kind: "RETRYABLE", code: "MALFORMED" };
      return { kind: "ACCEPTED", paEventId: String(parsed.data.id) };
    }
    if (isRetryableStatus(outcome.status)) return { kind: "RETRYABLE", code: String(outcome.status) };
    if (outcome.status >= 400 && outcome.status < 500) {
      return { kind: "REFUSED", code: refusalCode(outcome.status, outcome.json) };
    }
    return { kind: "RETRYABLE", code: String(outcome.status) };
  }

  // Retrouve un envoi par external_id (reprise après réponse perdue). null veut dire "absent avec certitude" et autorise
  // un nouvel envoi : on ne le renvoie que si la recherche a vraiment dépassé notBefore ou épuisé les pages.
  async findSubmitted(
    creds: PaCredentials,
    query: { externalId: string; notBefore: Date },
  ): Promise<PaFetchResult<{ paInvoiceId: string } | null>> {
    const threshold = query.notBefore.getTime() - LOOKUP_CLOCK_MARGIN_MS;
    let endingBeforeId: number | null = null;

    for (let page = 0; page < LOOKUP_MAX_PAGES; page += 1) {
      const params = new URLSearchParams({ direction: "out", order: "desc", limit: String(LOOKUP_PAGE_SIZE) });
      if (endingBeforeId !== null) params.set("ending_before_id", String(endingBeforeId));
      const result = await this.read(creds, `/v1.beta/invoices?${params.toString()}`, invoiceOverviewList);
      if (result.kind !== "OK") return result;

      const { data, has_before: hasBefore } = result.value;
      const match = data.find((item) => item.external_id === query.externalId);
      if (match) return { kind: "OK", value: { paInvoiceId: String(match.id) } };
      if (data.length === 0 || !hasBefore) return { kind: "OK", value: null };

      const oldestCreatedAt = Math.min(...data.map((item) => Date.parse(item.created_at)));
      if (oldestCreatedAt < threshold) return { kind: "OK", value: null };
      endingBeforeId = Math.min(...data.map((item) => item.id));
    }
    return { kind: "RETRYABLE", code: "LOOKUP_INCOMPLETE" };
  }

  async listEvents(
    creds: PaCredentials,
    query: { afterCursor: string | null; limit: number },
  ): Promise<PaFetchResult<PaEventPage>> {
    if (query.afterCursor !== null && !DECIMAL_ID_PATTERN.test(query.afterCursor)) {
      throw new Error("curseur PA invalide");
    }
    const params = new URLSearchParams({ limit: String(clampLimit(query.limit)) });
    if (query.afterCursor !== null) params.set("starting_after_id", query.afterCursor);

    const result = await this.read(creds, `/v1.beta/invoice_events?${params.toString()}`, eventListEnvelope);
    if (result.kind !== "OK") return result;

    const { events, maxId, unreadable } = toTolerantPaEvents(result.value.data);
    const lastCursor = maxId === null ? query.afterCursor : String(maxId);
    return {
      kind: "OK",
      value: { events, lastCursor, hasMore: result.value.has_after, ...(unreadable > 0 ? { unreadableEvents: unreadable } : {}) },
    };
  }

  async listInvoiceEvents(creds: PaCredentials, paInvoiceId: string): Promise<PaFetchResult<PaEvent[]>> {
    if (!DECIMAL_ID_PATTERN.test(paInvoiceId)) throw new Error("identifiant de facture PA invalide");
    const params = new URLSearchParams({ invoice_id: paInvoiceId, limit: String(MAX_EVENTS_PAGE_SIZE) });

    const result = await this.read(creds, `/v1.beta/invoice_events?${params.toString()}`, eventListEnvelope);
    if (result.kind !== "OK") return result;
    return { kind: "OK", value: toTolerantPaEvents(result.value.data).events };
  }

  // Lecture GET : tout ce qui n'est pas un 2xx lisible est un échec à réessayer (jamais de décision définitive
  // déduite d'une lecture).
  private async read<T>(creds: PaCredentials, path: string, schema: z.ZodType<T>): Promise<PaFetchResult<T>> {
    const outcome = await this.send(creds, path, { method: "GET" });
    if (outcome.kind === "AUTH_FAILED") return { kind: "AUTH_FAILED" };
    if (outcome.kind === "TRANSPORT") return { kind: "RETRYABLE", code: outcome.code };
    if (outcome.status < 200 || outcome.status >= 300) return { kind: "RETRYABLE", code: String(outcome.status) };
    const parsed = schema.safeParse(outcome.json);
    if (!parsed.success) return { kind: "RETRYABLE", code: "MALFORMED" };
    return { kind: "OK", value: parsed.data };
  }

  // Appel authentifié : jeton en cache ou nouveau jeton, rafraîchi UNE seule fois sur 401. 403 = échec d'authentification
  // sans nouvel essai. Le corps n'est lu que sous forme de JSON ; un corps illisible donne json = undefined.
  private async send(creds: PaCredentials, path: string, init: SendInit): Promise<SendOutcome> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.getToken(creds, attempt > 0);
      if (token.kind === "REJECTED") return { kind: "AUTH_FAILED" };
      if (token.kind === "FAILURE") return { kind: "TRANSPORT", code: token.code, transient: token.transient };

      let status: number;
      let json: unknown;
      try {
        const response = await this.fetchImpl(`${SUPER_PDP_BASE_URL}${path}`, {
          method: init.method,
          headers: { ...init.headers, Authorization: `Bearer ${token.token}` },
          body: init.body,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          // Aucune redirection suivie : un 3xx ne doit jamais rejouer le secret ou le jeton vers un autre hôte.
          redirect: "error",
        });
        status = response.status;
        json = parseJson(await response.text());
      } catch (error: unknown) {
        return { kind: "TRANSPORT", code: transportCode(error), transient: true };
      }

      if (status === 401 && attempt === 0) {
        this.tokens.delete(creds.clientId);
        continue;
      }
      if (status === 401 || status === 403) return { kind: "AUTH_FAILED" };
      return { kind: "RESPONSE", status, json };
    }
    return { kind: "AUTH_FAILED" };
  }

  private async getToken(creds: PaCredentials, forceRefresh: boolean): Promise<TokenOutcome> {
    const secretDigest = digestOf(creds.clientSecret);
    const cached = this.tokens.get(creds.clientId);
    if (!forceRefresh && cached && cached.secretDigest === secretDigest && cached.expiresAt > this.now()) {
      return { kind: "TOKEN", token: cached.token };
    }

    let status: number;
    let json: unknown;
    try {
      const response = await this.fetchImpl(`${SUPER_PDP_BASE_URL}/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
        }).toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        // Aucune redirection suivie : un 3xx ne doit jamais rejouer le secret ou le jeton vers un autre hôte.
        redirect: "error",
      });
      status = response.status;
      json = parseJson(await response.text());
    } catch (error: unknown) {
      return { kind: "FAILURE", code: transportCode(error), transient: true };
    }

    this.tokens.delete(creds.clientId);
    if (status === 400 || status === 401 || status === 403) return { kind: "REJECTED" };
    if (status < 200 || status >= 300) {
      return { kind: "FAILURE", code: String(status), transient: isTransientStatus(status) };
    }
    const parsed = tokenResponse.safeParse(json);
    if (!parsed.success) return { kind: "FAILURE", code: "MALFORMED", transient: false };

    const lifetimeSeconds = parsed.data.expires_in ?? DEFAULT_TOKEN_LIFETIME_SECONDS;
    this.tokens.set(creds.clientId, {
      token: parsed.data.access_token,
      expiresAt: this.now() + lifetimeSeconds * 1000 - TOKEN_EXPIRY_MARGIN_MS,
      secretDigest,
    });
    return { kind: "TOKEN", token: parsed.data.access_token };
  }
}

// JSON.parse sur un texte plafonné ; illisible ou trop gros donne undefined (jamais d'exception).
function parseJson(text: string): unknown {
  if (text.length === 0 || text.length > MAX_BODY_CHARS) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
