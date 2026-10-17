import { Injectable, Logger } from "@nestjs/common";
import type { FacturxPayload } from "./facturx-payload";

// FacturxClientService — client HTTP BEST-EFFORT du microservice Factur-X (FX-03, T-3-18).
//
// CONTRAT : generateFacturx() renvoie le PDF Factur-X (Buffer) ou null — il ne LÈVE JAMAIS. Service
// absent (FACTURX_URL non défini), arrêté (connexion refusée), lent (timeout), ou en erreur (422 payload
// invalide, 413, 500) -> null. L'appelant traduit null en facturxStatus=FAILED ; la facture reste ISSUED.
//
// Appelé APRÈS le commit d'émission, jamais dans une $transaction : un timeout ne doit jamais annuler un
// numéro FA légalement alloué. Le payload (identités client, montants) n'est JAMAIS loggé.

const DEFAULT_TIMEOUT_MS = 10_000;
const PDF_MAGIC = "%PDF";
const MAX_LOGGED_BODY_CHARS = 300;

function timeoutMs(): number {
  const raw = Number(process.env.FACTURX_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
}

@Injectable()
export class FacturxClientService {
  private readonly logger = new Logger(FacturxClientService.name);

  async generateFacturx(payload: FacturxPayload): Promise<Buffer | null> {
    const baseUrl = process.env.FACTURX_URL;
    if (!baseUrl) {
      this.logger.warn("FACTURX_URL non défini : génération Factur-X ignorée");
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs());
    try {
      const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/facturx/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) {
        // 422 Pydantic = chemins d'erreur sans écho de la donnée (cf. 03-05) : loggable tronqué.
        const detail = (await res.text()).slice(0, MAX_LOGGED_BODY_CHARS);
        this.logger.warn(`Service Factur-X : HTTP ${res.status} ${detail}`);
        return null;
      }
      const pdf = Buffer.from(await res.arrayBuffer());
      if (pdf.subarray(0, PDF_MAGIC.length).toString("latin1") !== PDF_MAGIC) {
        this.logger.warn("Service Factur-X : réponse 200 qui n'est pas un PDF");
        return null;
      }
      return pdf;
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.name : "unknown";
      this.logger.warn(`Service Factur-X injoignable ou trop lent (${reason})`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
