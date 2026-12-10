// Décodage des octets d'un relevé en texte. Le jeu de caractères se décide AVANT toute lecture : BOM UTF-8 ou UTF-16,
// sinon UTF-8 strict, sinon windows-1252 (ISO-8859-1 se décode aussi par cette table). Un fichier qui déclare cp1252
// mais dont les octets sont aussi de l'UTF-8 valide est lu en UTF-8 : cas limite accepté.

const UTF8_BOM_LENGTH = 3;
const UTF16_BOM_LENGTH = 2;

// Points de code windows-1252 des octets 0x80 à 0x9F (0 = non défini, l'octet garde sa valeur latin1). Table explicite
// plutôt que TextDecoder("windows-1252") : certaines versions de Node décodent ce jeu comme du latin1 et rendent 0x80
// en U+0080 au lieu du symbole euro.
const CP1252_C1 = [
  0x20ac, 0, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0, 0x017d, 0,
  0, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0, 0x017e, 0x0178,
] as const;
const C1_START = 0x80;

/** windows-1252 : latin1 pour tout sauf la plage 0x80-0x9F, remplacée par la table. */
function decodeWindows1252(buf: Buffer): string {
  return buf.toString("latin1").replace(/[\u0080-\u009f]/g, (ch) => {
    const mapped = CP1252_C1[ch.charCodeAt(0) - C1_START] ?? 0;
    return mapped === 0 ? ch : String.fromCharCode(mapped);
  });
}

/** Décode les octets d'un fichier de relevé. Ne lève jamais : un octet invalide en UTF-8 bascule en windows-1252. */
export function decodeBytes(buf: Buffer): string {
  if (buf.length >= UTF8_BOM_LENGTH && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(buf.subarray(UTF8_BOM_LENGTH));
  }
  if (buf.length >= UTF16_BOM_LENGTH && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(buf.subarray(UTF16_BOM_LENGTH));
  }
  if (buf.length >= UTF16_BOM_LENGTH && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(buf.subarray(UTF16_BOM_LENGTH));
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    // Octets invalides en UTF-8 : banque française en windows-1252.
    return decodeWindows1252(buf);
  }
}
