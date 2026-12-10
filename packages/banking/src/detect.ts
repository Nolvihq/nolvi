// Détection du format d'un relevé sur son CONTENU : le nom et l'extension du fichier ne sont jamais lus.

import type { BankFormat } from "./types";

/** Format reconnu d'un texte décodé, ou null pour un balisage inconnu (HTML, autre XML). */
export function detectFormat(text: string): BankFormat | null {
  const head = text.trimStart();
  if (head.startsWith("OFXHEADER:") || head.includes("<?OFX") || head.includes("<OFX>")) return "OFX";
  if (head.startsWith("<")) return head.includes("BkToCstmrStmt") ? "CAMT053" : null;
  return "CSV";
}
