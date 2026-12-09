import type { DynamicModule } from "@nestjs/common";
import { isEeEntry, verifyLicenseKey, type EditionLogLevel, type EeEntry, type VerifiedLicense } from "@nolvi/edition";
import { loadEeEntry } from "./ee-loader";

// Composition de l'édition (D5, D6, D7) : vérifier la clé, ALORS SEULEMENT charger ee.js, puis créer le module.
// Ne lève jamais : toute issue autre que « clé valide, bundle présent et conforme » rend null (édition libre inchangée)
// et écrit exactement UNE ligne de journal, en anglais, sans la clé ni aucun de ses segments (T-02.3-04).
// Le câblage Nest est dans EditionModule (plan 02.3-09).

export interface EditionDeps {
  /** Valeur brute de NOLVI_LICENSE_KEY ; absente, vide ou faite d'espaces = pas de clé. */
  readonly licenseKey: string | undefined;
  readonly publicKeys: Readonly<Record<string, string>>;
  readonly now: Date;
  readonly log: (level: EditionLogLevel, message: string) => void;
  /** Substituable dans les specs ; par défaut le chargeur de production. */
  readonly loadEntry?: () => Promise<unknown>;
}

const FREE_EDITION = "free edition";

type Log = EditionDeps["log"];

// Le journal ne reçoit que des codes de raison et des noms d'erreur : le message d'une erreur peut citer la clé (T-02.3-15).
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function isDynamicModule(value: unknown): value is DynamicModule {
  return typeof value === "object" && value !== null && typeof (value as { module?: unknown }).module === "function";
}

/** L'entrée d'ee.js, ou null après avoir écrit l'unique ligne de journal expliquant pourquoi il n'y en a pas. */
async function loadBundle(loadEntry: () => Promise<unknown>, log: Log): Promise<EeEntry | null> {
  let entry: unknown;
  try {
    entry = await loadEntry();
  } catch (error) {
    log("warn", `Enterprise bundle could not be loaded (${errorName(error)}): ${FREE_EDITION}`);
    return null;
  }
  if (entry === null || entry === undefined) {
    log("info", `License key valid but no enterprise bundle next to the API: ${FREE_EDITION}`);
    return null;
  }
  if (!isEeEntry(entry)) {
    log("warn", `Enterprise bundle has no valid entry: ${FREE_EDITION}`);
    return null;
  }
  return entry;
}

/** Le module de l'entrée, ou null après avoir écrit l'unique ligne de journal expliquant l'échec de createModule. */
function createEeModule(entry: EeEntry, license: VerifiedLicense, log: Log): DynamicModule | null {
  let created: unknown;
  try {
    created = entry.createModule({ license, log: (level, message) => log(level, message) });
  } catch (error) {
    log("warn", `Enterprise module could not be created (${errorName(error)}): ${FREE_EDITION}`);
    return null;
  }
  if (!isDynamicModule(created)) {
    log("warn", `Enterprise module creation returned no module: ${FREE_EDITION}`);
    return null;
  }
  return created;
}

export async function resolveEeModule(deps: EditionDeps): Promise<DynamicModule | null> {
  const { publicKeys, now, log, loadEntry = () => loadEeEntry() } = deps;

  const token = deps.licenseKey?.trim() ?? "";
  if (token === "") {
    log("info", `No license key: ${FREE_EDITION}`);
    return null;
  }

  const check = verifyLicenseKey(token, { publicKeys, now });
  if (!check.ok) {
    log("warn", `License key rejected (${check.reason}): ${FREE_EDITION}`);
    return null;
  }
  const { license } = check;

  const entry = await loadBundle(loadEntry, log);
  if (!entry) return null;
  const created = createEeModule(entry, license, log);
  if (!created) return null;

  // Le nom du client vient de la charge signée sans restriction de caractères : JSON.stringify échappe saut de ligne et
  // caractères de contrôle, la ligne de journal reste une seule ligne.
  log("info", `Enterprise edition loaded (kid ${license.kid}, customer ${JSON.stringify(license.customer)}, expires ${license.expiresAt.toISOString()})`);
  return created;
}
