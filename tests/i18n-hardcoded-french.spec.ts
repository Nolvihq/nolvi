import { describe, expect, it } from "vitest";
import {
  LOCALE_TAG_ALLOWED,
  type ScanFamily,
  exclusionReason,
  extractCandidates,
  findHardcodedFrench,
  findServerViolations,
  folderOf,
  isFrenchCandidate,
  isIgnoredLine,
  isInScope,
  isKeyShaped,
  readText,
  scanTargets,
  scopePrefixes,
  throwStatements,
} from "./support/i18n-scan";

// Détecteur de français en dur (I18N-01, D-22) en mode strict. Il balaie les textes de l'interface (web et portail,
// `.ts` et `.tsx`, chaînes et texte JSX), les messages des erreurs HTTP du serveur sans clé i18nKey, et les fichiers
// de texte serveur (mails, PDF, MCP, exports).
// Mode : strict par défaut (toute violation fait échouer, aucune variable d'environnement requise). I18N_STRICT=0 est une
// échappatoire locale : il compte et affiche sans échouer. Périmètre ciblé : I18N_SCOPE (préfixes
// séparés par des virgules, dossier ou fichier) pour prouver un plan de zone sans dépendre des autres.
// Le détecteur est un plancher, pas une preuve (faux négatifs sur mots isolés et texte JSX fragmenté, A-B12).
// Lecture du système de fichiers seulement : aucune base, aucun réseau.

const STRICT = process.env.I18N_STRICT !== "0";
const UI_FLOOR = 250;

// --- Cas unitaires ----------------------------------------------------------------------------------------------

describe("findHardcodedFrench : interface", () => {
  it.each([
    ["texte JSX", "const a = <p>Aucune facture</p>;", "Aucune facture"],
    ["attribut placeholder", 'const a = <input placeholder="Rechercher un client" />;', "Rechercher un client"],
    ["libellé de domaine d'un mot", 'const a = { label: "Brouillon" };', "Brouillon"],
    ["message de toast", 'toast.error("Impossible d\'enregistrer.");', "Impossible d'enregistrer."],
    ["lettre accentuée", 'const a = "Données";', "Données"],
    ["gabarit", "const a = `Facture ${n} émise`;", "Facture"],
  ])("signale : %s", (_label, source, text) => {
    const found = findHardcodedFrench(source);
    expect(found.length).toBeGreaterThan(0);
    expect(found[0]?.text).toContain(text);
  });

  it.each([
    ["clé de traduction", 't("invoice:status.draft")'],
    ["classe CSS", 'const a = <p className="text-sm">{x}</p>;'],
    ["import", 'import x from "./y";'],
    ["import dynamique et require", 'const m = import("./é"); const r = require("./ü");'],
    ["URL", 'const a = "https://example.com";'],
    ["chaîne en forme de clé", 'const a = "settings-vat:regime.label";'],
    ["type littéral", 'type Statut = "Brouillon" | "Émise";'],
    ["nom de propriété", 'const a = { "Déjà": 1 };'],
    ["marqueur sur la ligne", 'const a = "Données"; // i18n-ignore: identifiant technique'],
    ["marqueur JSX sur la ligne", "const a = <p>Données {/* i18n-ignore: démo */}</p>;"],
    ["marqueur sur la ligne précédente", 'const a = {\n  // i18n-ignore: valeur stockée\n  nom: "Données",\n};'],
    ["appel au logger", 'logger.warn("Échec du traitement");'],
    ["appel à console", 'console.error("Échec du traitement");'],
    ["mot anglais composé", 'const a = "non-empty value";'],
    ["commentaire", "// Aucune facture trouvée"],
  ])("ignore : %s", (_label, source) => {
    expect(findHardcodedFrench(source)).toEqual([]);
  });

  it("signale le tag de locale français hors fichier de formatage", () => {
    const source = 'const f = new Intl.NumberFormat("fr-FR");';
    expect(findHardcodedFrench(source).map((entry) => entry.text)).toEqual(["fr-FR"]);
    expect(findHardcodedFrench(source, { allowFrenchLocaleTag: true })).toEqual([]);
  });

  it("donne la ligne du texte JSX multiligne", () => {
    expect(findHardcodedFrench("const a = (\n  <p>\n    Aucune facture\n  </p>\n);").map((entry) => entry.line)).toEqual([3]);
  });

  it("garde la ligne des chaînes de modules .ts (cartes de libellés)", () => {
    const source = 'export const STATUS_LABELS = {\n  draft: "Brouillon",\n  sent: "Envoyée",\n};';
    expect(findHardcodedFrench(source).map((entry) => entry.line)).toEqual([2, 3]);
  });
});

describe("isFrenchCandidate, isKeyShaped, isIgnoredLine, extractCandidates", () => {
  it("reconnaît accents, mots-outils et libellés de domaine, pas l'anglais", () => {
    expect(isFrenchCandidate("Total TTC")).toBe(true);
    expect(isFrenchCandidate("Voulez-vous continuer")).toBe(true);
    expect(isFrenchCandidate("Save the invoice")).toBe(false);
    expect(isFrenchCandidate("x")).toBe(false);
  });

  it("reconnaît une forme de clé", () => {
    expect(isKeyShaped("settings-vat:regime.label")).toBe(true);
    expect(isKeyShaped("Aucune facture")).toBe(false);
  });

  it("reconnaît les lignes à ignorer", () => {
    expect(isIgnoredLine("x // i18n-ignore: raison")).toBe(true);
    expect(isIgnoredLine("this.logger.error(m)")).toBe(true);
    expect(isIgnoredLine("const l = new Logger()")).toBe(true);
    expect(isIgnoredLine("console.log(x)")).toBe(true);
    expect(isIgnoredLine("const a = 1")).toBe(false);
  });

  it("extrait chaînes et texte JSX avec leur ligne, sans espaces superflus", () => {
    expect(extractCandidates('const a = "ab";\nconst b = <i>  cd   ef </i>;')).toEqual([
      { line: 1, text: "ab" },
      { line: 2, text: "cd ef" },
    ]);
  });
});

describe("findServerViolations : erreurs HTTP du serveur", () => {
  it("signale un message français littéral", () => {
    const found = findServerViolations('throw new NotFoundException("Facture introuvable.");');
    expect(found).toEqual([{ line: 1, text: "Facture introuvable." }]);
  });

  it("signale une constante de message", () => {
    expect(findServerViolations("throw new ForbiddenException(TEAM_MESSAGE);")).toHaveLength(1);
    expect(findServerViolations("throw new ConflictException(TIMER_ERRORS.CONCURRENT);")[0]?.text).toBe("TIMER_ERRORS.CONCURRENT");
  });

  it("ignore une erreur portant i18nKey", () => {
    expect(findServerViolations('throw new NotFoundException({ i18nKey: "api.invoices.not_found", message: "Facture introuvable." });')).toEqual([]);
  });

  it("ignore l'erreur sans message, les membres de HttpStatus et une Error simple", () => {
    expect(findServerViolations("throw new NotFoundException();")).toEqual([]);
    expect(findServerViolations("throw new HttpException(msg, HttpStatus.NOT_FOUND);")).toEqual([]);
    expect(findServerViolations('throw new Error("Facture introuvable.");')).toEqual([]);
  });

  it("ignore une constante de code machine (propriété code), pas une constante de message", () => {
    expect(findServerViolations("throw new ConflictException({ code: EINVOICE_ERROR_CODE.SIREN_MISMATCH, message: m });")).toEqual([]);
    expect(findServerViolations("throw new ConflictException({ code: MISMATCH, message: m });")).toEqual([]);
    expect(findServerViolations("throw new ConflictException({ code: X_CODE.Y, message: TEAM_MESSAGE });")).toHaveLength(1);
  });

  it("ignore une ligne qui appelle le logger", () => {
    expect(findServerViolations('this.logger.warn("x", new BadRequestException("Données invalides."));')).toEqual([]);
  });

  it("décrit chaque erreur construite", () => {
    const [error] = throwStatements('throw new APIError("Accès refusé");');
    expect(error).toMatchObject({ line: 1, hasI18nKey: false, constants: [] });
    expect(error?.literals).toEqual([{ line: 1, text: "Accès refusé" }]);
  });
});

describe("exclusions", () => {
  it("excluent le texte opérateur, les dictionnaires et les aides de test avec une raison", () => {
    expect(exclusionReason("apps/api/src/config/env.ts")).toContain("A-B10");
    expect(exclusionReason("apps/api/src/cli.ts")).toContain("A-B10");
    expect(exclusionReason("apps/web/src/entities/invoice/status.i18n.ts")).toContain("A-B11");
    expect(exclusionReason("apps/api/src/mail/templates/messages.ts")).toContain("A-B11");
    expect(exclusionReason("apps/api/src/test-helpers/db.ts")).toContain("test");
    expect(exclusionReason("apps/web/src/altcha.d.ts")).toContain("types");
  });

  it("ne cache pas les modules de libellés ni les fichiers de pages", () => {
    expect(exclusionReason("apps/web/src/entities/invoice/status.ts")).toBeNull();
    expect(exclusionReason("apps/web/src/pages/time/ui/time-page.tsx")).toBeNull();
  });
});

// --- Balayage réel ----------------------------------------------------------------------------------------------

const prefixes = scopePrefixes();
const scoped = prefixes !== null;

interface Violation {
  readonly family: ScanFamily;
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

const targets = scanTargets().filter((target) => !scoped || isInScope(target.path, prefixes));

function sweep(): Violation[] {
  return targets.flatMap(({ family, path }) => {
    const source = readText(path);
    const found =
      family === "serveur-exceptions"
        ? findServerViolations(source)
        : findHardcodedFrench(source, { allowFrenchLocaleTag: LOCALE_TAG_ALLOWED.includes(path) });
    return found.map(({ line, text }) => ({ family, path, line, text }));
  });
}

function countBy(violations: readonly Violation[], key: (violation: Violation) => string): string[] {
  const counts = new Map<string, number>();
  for (const violation of violations) counts.set(key(violation), (counts.get(key(violation)) ?? 0) + 1);
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => `  ${name}: ${count}`);
}

describe("français en dur : balayage réel", () => {
  it.skipIf(scoped)(`balaie au moins ${UI_FLOOR} fichiers d'interface (le test ne passe pas à vide)`, () => {
    expect(targets.filter((target) => target.family === "ui").length).toBeGreaterThanOrEqual(UI_FLOOR);
  });

  it(STRICT ? "aucun français en dur (mode strict)" : "compte le français en dur (mode non strict, échappatoire locale)", () => {
    if (scoped && targets.length === 0) {
      throw new Error(`aucun fichier dans le périmètre I18N_SCOPE (${(prefixes ?? []).join(", ")})`);
    }
    const violations = sweep();
    if (!STRICT) {
      const byFamily = countBy(violations, (violation) => violation.family);
      const byFolder = countBy(violations, (violation) => folderOf(violation.path));
      console.info(
        [
          `Français en dur (non strict) : ${violations.length} candidats dans ${targets.length} fichiers balayés`,
          "Par famille :",
          ...byFamily,
          "Par dossier :",
          ...byFolder,
        ].join("\n"),
      );
      return;
    }
    expect(violations.map(({ path, line, text }) => `${path}:${line}: "${text}"`)).toEqual([]);
  });
});
