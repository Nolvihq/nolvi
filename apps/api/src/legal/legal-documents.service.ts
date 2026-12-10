import { open, realpath } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { Inject, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { ACCOUNT_ERROR_CODE, type LegalDocument, type LegalDocumentDto } from "@nolvi/shared";
import { InstanceConfigService } from "../instance/instance-config.service";
import type { ApiLocale } from "../i18n/locale";
import { buildProcessors } from "./processors";
import { hasUnfilledPlaceholder, NEUTRAL_TEXT } from "./placeholders";
import { PRIVACY_EN_TEMPLATE } from "./templates/privacy.en.template";
import { PRIVACY_TEMPLATE } from "./templates/privacy.template";
import { TERMS_EN_TEMPLATE } from "./templates/terms.en.template";
import { TERMS_TEMPLATE } from "./templates/terms.template";

const MAX_LEGAL_FILE_BYTES = 200 * 1024;

// Deux modèles fixes par document, choisis par la langue de la requête déjà réduite à fr ou en (T-06-152).
const TEMPLATES: Record<ApiLocale, Record<LegalDocument, string>> = {
  fr: { terms: TERMS_TEMPLATE, privacy: PRIVACY_TEMPLATE },
  en: { terms: TERMS_EN_TEMPLATE, privacy: PRIVACY_EN_TEMPLATE },
};

const TITLES: Record<ApiLocale, Record<LegalDocument, string>> = {
  fr: { terms: "Conditions d'utilisation", privacy: "Politique de confidentialité" },
  en: { terms: "Terms of use", privacy: "Privacy policy" },
};

// Refus de lecture propre à Nolvi : le code seul est journalisé (ENOENT/EACCES pour les erreurs système).
class LegalFileError extends Error {
  constructor(readonly code: "PATH_TRAVERSAL" | "OUTSIDE_MOUNT" | "NOT_A_FILE" | "TOO_LARGE") {
    super(code);
  }
}

// Lit le Markdown monté par l'opérateur. Répertoire monté = celui qui contient le fichier désigné : un
// segment `..` est refusé, et le chemin réel (liens suivis) doit rester dans ce répertoire, donc un lien
// symbolique vers l'extérieur est refusé (T-04-45). Taille bornée à l'ouverture (T-04-48). Toute erreur
// remonte telle quelle : l'appelant n'en journalise que le code, sans chemin ni message (T-04-47).
async function readMountedFile(configuredPath: string): Promise<string> {
  if (configuredPath.split(/[\\/]+/).includes("..")) throw new LegalFileError("PATH_TRAVERSAL");
  const requested = resolve(configuredPath);
  const mountedDir = await realpath(dirname(requested));
  const realPath = await realpath(requested);
  if (!realPath.startsWith(mountedDir + sep)) throw new LegalFileError("OUTSIDE_MOUNT");

  const handle = await open(realPath, "r");
  try {
    if (!(await handle.stat()).isFile()) throw new LegalFileError("NOT_A_FILE");
    // Un octet de plus que le plafond : détecte un fichier qui grossit après le stat.
    const buffer = Buffer.alloc(MAX_LEGAL_FILE_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_LEGAL_FILE_BYTES) throw new LegalFileError("TOO_LARGE");
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

// Textes légaux publics (D-22, D-23) : version et fichier lus de la config d'instance à chaque appel, pour
// que l'opérateur remplace un fichier sans redémarrer.
@Injectable()
export class LegalDocumentsService {
  private readonly logger = new Logger(LegalDocumentsService.name);
  private readonly warned = new Set<LegalDocument>();

  constructor(@Inject(InstanceConfigService) private readonly instance: InstanceConfigService) {}

  // Le fichier de l'opérateur reste monolingue et servi tel quel quelle que soit la langue (A-B24). La version
  // vient de la config : un même numéro désigne le jeu de textes, dans les deux langues.
  async get(document: LegalDocument, locale: ApiLocale = "fr"): Promise<LegalDocumentDto> {
    const config = this.instance.get();
    const filePath = config.legalFiles[document];
    const markdown = this.guardUnfilled(
      document,
      locale,
      filePath === null ? TEMPLATES[locale][document] : await this.readOperatorText(document, filePath),
    );
    return {
      document,
      title: TITLES[locale][document],
      version: config.legalVersions[document],
      markdown,
      isTemplate: filePath === null || markdown === NEUTRAL_TEXT[locale][document],
      // Toujours généré depuis la config, jamais lu du fichier de l'opérateur (D-24).
      processors: document === "privacy" ? buildProcessors(config, locale) : null,
    };
  }

  // En production, un texte qui garde un marqueur « à compléter » (modèle fourni par Nolvi ou fichier d'opérateur
  // à moitié rempli) n'est jamais servi : un texte neutre le remplace et l'opérateur le lit dans le journal.
  // Hors production, le modèle reste servi tel quel (démo, développement).
  private guardUnfilled(document: LegalDocument, locale: ApiLocale, markdown: string): string {
    if (process.env.NODE_ENV !== "production" || !hasUnfilledPlaceholder(markdown)) return markdown;
    // Un seul avertissement par document : get() est appelé à chaque requête de la page publique.
    if (!this.warned.has(document)) {
      this.warned.add(document);
      this.logger.warn(
      `Texte légal ${document} non servi : il contient encore un marqueur à compléter. Montez un fichier rempli (LEGAL_${document === "terms" ? "TERMS" : "PRIVACY"}_FILE).`,
    );
    }
    return NEUTRAL_TEXT[locale][document];
  }

  // Un fichier illisible n'est jamais remplacé par le modèle : l'erreur de montage doit se voir. Ni le
  // chemin ni le message système ne sortent, ni dans la réponse ni dans le journal : seul le code d'erreur
  // (ENOENT, EACCES...) est journalisé, pour que l'opérateur distingue un fichier absent d'un droit manquant.
  private async readOperatorText(document: LegalDocument, filePath: string): Promise<string> {
    try {
      return await readMountedFile(filePath);
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      this.logger.warn(`Texte légal indisponible : ${document} (${typeof code === "string" ? code : "UNKNOWN"})`);
      // i18n-ignore: la page publique lit le code d'erreur ; le corps reste celui d'avant (ni statusCode ni error)
      throw new ServiceUnavailableException({
        code: ACCOUNT_ERROR_CODE.LEGAL_DOCUMENT_UNAVAILABLE,
        message: "Texte indisponible.",
      });
    }
  }
}
