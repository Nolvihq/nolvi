import { Injectable, OnModuleDestroy, ServiceUnavailableException } from "@nestjs/common";
import puppeteer, { type Browser } from "puppeteer";
import { generateHTML } from "@tiptap/html";
import { PROPOSAL_EXTENSIONS } from "@nolvi/shared";
import type { QuoteLineDto, VatTotalsDto } from "@nolvi/shared";
import { wrapTemplate, type PdfTemplateLine } from "./pdf-template";
import { pdfFormatters, type PdfLocale } from "./pdf.i18n";
import { RenderLimiter, RenderQueueFullError, resolvePdfMaxConcurrency } from "./render-limiter";

// PdfService — rend une proposition en PDF FIDÈLE à l'éditeur (PROP-07).
//
// FIDÉLITÉ (clé) : le corps est rendu par generateHTML(bodyJson, PROPOSAL_EXTENSIONS) — la MÊME liste
// d'extensions Tiptap que l'éditeur web (source unique @nolvi/shared). Le serveur produit donc le
// MÊME HTML que l'éditeur, zéro dérive. Le wrapper ajoute header org + tableau devis + total.
//
// PERF (Pitfall 3 / T-3-pdf-dos) : UNE instance Browser réutilisée — pas de launch() par requête (~300ms).
// Chaque rendu ouvre/ferme une page (page.close() en finally).
//
// MÉMOIRE : Chromium est lancé au PREMIER rendu, pas au démarrage : une instance qui ne produit aucun PDF
// ne garde pas un navigateur en mémoire. Seul ce premier rendu paie le lancement ; un lancement raté ou un
// Chromium arrêté est relancé au rendu suivant.
//
// CHARGE : au plus PDF_MAX_CONCURRENCY rendus simultanés (défaut 2, RenderLimiter) ; les autres attendent leur tour.
// Chaque page Chromium pèse plusieurs dizaines de Mo : sans borne, une rafale sature la mémoire du conteneur.
//
// SÉCURITÉ : args --no-sandbox/--disable-setuid-sandbox (requis en conteneur, T-3-pdf-sandbox) ;
// executablePath via PUPPETEER_EXECUTABLE_PATH en Docker (Chromium apt), sinon Chromium bundlé en dev.
// setContent(html, {waitUntil:"load"}) — HTML AUTONOME inline, JAMAIS de navigation vers une URL externe (T-3-pdf-ssrf).

// Montants et date du header formatés dans la langue du document (fr-FR "12,35 €" ou en-GB "€12.35"), voir
// pdf.i18n.ts. Les valeurs arrivent en string (Decimal->string au boundary).

// Entrées de rendu : tout ce que le service a besoin pour produire le document (issu de getProposal
// + nom de l'org). bodyJson est un document ProseMirror org-owned ; montants en string.
export interface RenderProposalInput {
  title: string;
  bodyJson: unknown;
  // Sans le marqueur interne needsReview (D-07) : le PDF et le lien client ne le voient jamais.
  lines: Omit<QuoteLineDto, "needsReview">[];
  grandTotal: string;
  vatTotals?: VatTotalsDto; // bloc HT/TVA/TTC + mention légale (TVA-02/03/04)
  org: { name: string };
  // Langue du document (langue de l'organisation au rendu) ; absente = fr.
  locale?: PdfLocale;
}

@Injectable()
export class PdfService implements OnModuleDestroy {
  private browser: Promise<Browser> | undefined;
  private readonly limiter = new RenderLimiter(resolvePdfMaxConcurrency(process.env.PDF_MAX_CONCURRENCY));

  async onModuleDestroy(): Promise<void> {
    const browser = this.browser;
    this.browser = undefined;
    await (await browser?.catch(() => undefined))?.close();
  }

  // Une seule promesse de lancement partagée : une rafale de premiers rendus ne lance qu'un Chromium.
  private getBrowser(): Promise<Browser> {
    if (!this.browser) {
      // En Docker : Chromium système (apt). En dev hôte : undefined -> Chromium téléchargé par Puppeteer.
      const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || undefined;
      const launching = puppeteer.launch({
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
        executablePath,
      });
      const forget = () => {
        if (this.browser === launching) this.browser = undefined;
      };
      // Chromium arrêté (plantage, processus tué) : le rendu suivant en relance un au lieu d'échouer jusqu'au redémarrage.
      launching.then((browser) => browser.on("disconnected", forget), forget);
      this.browser = launching;
    }
    return this.browser;
  }

  // Rend le PDF d'une proposition. Retourne le PDF en Buffer (commence par les octets "%PDF").
  async renderProposalPdf(input: RenderProposalInput): Promise<Buffer> {
    // FIDÉLITÉ : même extensions que l'éditeur -> même HTML. bodyJson est un doc ProseMirror valide.
    const bodyHtml = generateHTML(input.bodyJson as never, PROPOSAL_EXTENSIONS as never);

    const locale = input.locale ?? "fr";
    const fmt = pdfFormatters(locale);
    const templateLines: PdfTemplateLine[] = input.lines.map((l) => ({
      description: l.description,
      quantity: l.quantity,
      unitPriceFormatted: fmt.eur(l.unitPrice),
      lineTotalFormatted: fmt.eur(l.lineTotal),
    }));

    const html = wrapTemplate({
      orgName: input.org.name,
      date: fmt.date(new Date()),
      title: input.title,
      bodyHtml,
      lines: templateLines,
      grandTotalFormatted: fmt.eur(input.grandTotal),
      vatTotals: input.vatTotals,
      locale,
    });

    return this.renderHtmlPdf(html);
  }

  // Rend un document HTML AUTONOME (inline, aucune ressource réseau) en PDF A4 via le Browser partagé.
  // Générique (Plan 02-05) : réutilisé par @nolvi/invoicing pour le PDF de facture. Le HTML DOIT être
  // autonome (CSS inline, jamais de navigation URL externe — T-3-pdf-ssrf). Retourne un Buffer "%PDF".
  async renderHtmlPdf(html: string): Promise<Buffer> {
    try {
      return await this.limiter.run(async () => {
        const page = await (await this.getBrowser()).newPage();
        try {
          // HTML autonome inline (CSS inline, aucune ressource réseau) -> "load" suffit (Pitfall 3).
          await page.setContent(html, { waitUntil: "load" });
          const pdf = await page.pdf({ format: "A4", printBackground: true });
          return Buffer.from(pdf);
        } finally {
          await page.close();
        }
      });
    } catch (err) {
      if (err instanceof RenderQueueFullError) {
        throw new ServiceUnavailableException({
          code: "PDF_RENDER_BUSY",
          message: "Too many PDF renders in progress, retry shortly.",
        });
      }
      throw err;
    }
  }
}
