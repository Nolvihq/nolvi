import { createHash } from "node:crypto";
import type {
  PaConnectionTestResult,
  PaCredentials,
  PaEventPage,
  PaEvent,
  PaFetchResult,
  PaPort,
  PaSubmitInput,
  PaSubmitResult,
} from "../pa-port";
import { company, tokenResponse } from "./superpdp.schemas";

// URL de base CONSTANTE : jamais une saisie utilisateur (anti-SSRF, T-06-531). Bac à sable et production partagent
// le même hôte, c'est la clé d'API qui décide (company.env).
export const SUPER_PDP_BASE_URL = "https://api.superpdp.tech";

const REQUEST_TIMEOUT_MS = 30_000;
// La doc annonce 30 minutes ("mais nous pourrions changer cette constante") : repli prudent à 25 minutes.
const DEFAULT_TOKEN_LIFETIME_SECONDS = 25 * 60;
const TOKEN_EXPIRY_MARGIN_MS = 60_000;
// Plafond de lecture d'un corps de réponse : une réponse de tiers ne doit pas pouvoir saturer la mémoire.
const MAX_BODY_CHARS = 10_000_000;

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
  body?: Uint8Array;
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

export class SuperPdpAdapter implements PaPort {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  // Jetons en mémoire seulement, par clientId : jamais persistés.
  private readonly tokens = new Map<string, CachedToken>();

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

  submit(_creds: PaCredentials, _input: PaSubmitInput): Promise<PaSubmitResult> {
    return Promise.reject(new Error("Non implémenté"));
  }

  findSubmitted(
    _creds: PaCredentials,
    _query: { externalId: string; notBefore: Date },
  ): Promise<PaFetchResult<{ paInvoiceId: string } | null>> {
    return Promise.reject(new Error("Non implémenté"));
  }

  listEvents(
    _creds: PaCredentials,
    _query: { afterCursor: string | null; limit: number },
  ): Promise<PaFetchResult<PaEventPage>> {
    return Promise.reject(new Error("Non implémenté"));
  }

  listInvoiceEvents(_creds: PaCredentials, _paInvoiceId: string): Promise<PaFetchResult<PaEvent[]>> {
    return Promise.reject(new Error("Non implémenté"));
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
