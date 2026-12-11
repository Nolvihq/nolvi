import { BANK_FILE_EXTENSIONS, BANK_FILE_MAX_BYTES } from "@nolvi/shared";

// Contrôle du fichier de relevé avant envoi : confort d'interface, le serveur reste l'autorité (taille, format).

export type BankFileCheck = { ok: true } | { ok: false; key: "too_large" | "bad_extension" };

export function checkBankFile(file: { name: string; size: number }): BankFileCheck {
  if (file.size > BANK_FILE_MAX_BYTES) return { ok: false, key: "too_large" };
  const dot = file.name.lastIndexOf(".");
  const extension = dot === -1 ? "" : file.name.slice(dot).toLowerCase();
  const allowed: readonly string[] = BANK_FILE_EXTENSIONS;
  return allowed.includes(extension) ? { ok: true } : { ok: false, key: "bad_extension" };
}
