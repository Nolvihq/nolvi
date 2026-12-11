// Lecteur XML minimal pour CAMT.053 et OFX 2.x (BANK-06). Entrée non fiable : aucune DTD, aucune entité externe,
// aucune résolution d'URI. Tout `<!DOCTYPE` ou `<!ENTITY` est refusé avant la lecture ; seules les cinq entités
// nommées et les références numériques valides sont décodées. Lecture en une passe, itérative, bornée en profondeur,
// en nombre d'éléments et en taille de balise.

import { BankParseError, type BankParseErrorCode } from "./errors";

export const XML_MAX_DEPTH = 64;
export const XML_MAX_ELEMENTS = 500_000;
// Une balise plus longue est refusée : elle borne le balayage des attributs.
const XML_MAX_TAG_LENGTH = 65_536;
const ELEMENT_NAME_MAX = 64;
const MAX_CODE_POINT = 0x10ffff;
const SURROGATE_MIN = 0xd800;
const SURROGATE_MAX = 0xdfff;

export interface XmlNode {
  /** Nom local (après le dernier `:`). */
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Texte propre du nœud, blancs réduits, rogné. */
  text: string;
  /** Ligne (1-based) de la balise ouvrante. */
  line: number;
}

interface OpenFrame {
  node: XmlNode;
  qualifiedName: string;
  parts: string[];
}

const FORBIDDEN_DECLARATION = /<!\s*(?:DOCTYPE|ENTITY)/i;
// Nom ancré au début d'un mot (précédé d'un blanc ou du début du texte) : sans cette ancre, chaque position d'un long
// mot sans « = » relance un balayage jusqu'à la fin du mot, soit un temps quadratique sur une balise de 64 Ko.
const ATTRIBUTE = /(?<![^\s])([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const REFERENCE = /&(?:#([0-9]+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));|&/g;
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** Ligne (1-based) d'un offset, comptée à la demande : réservé aux erreurs et aux lecteurs SGML. */
export function lineOfOffset(text: string, offset: number): number {
  let line = 1;
  let at = text.indexOf("\n");
  while (at !== -1 && at < offset) {
    line += 1;
    at = text.indexOf("\n", at + 1);
  }
  return line;
}

function localName(qualified: string): string {
  return qualified.slice(qualified.lastIndexOf(":") + 1);
}

function isValidCodePoint(value: number): boolean {
  return value > 0 && value <= MAX_CODE_POINT && !(value >= SURROGATE_MIN && value <= SURROGATE_MAX);
}

/** Décode les références d'un texte. `fail` lève l'erreur avec la bonne localisation. */
function decodeEntities(raw: string, fail: (code: BankParseErrorCode, at: number) => never, base: number): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(REFERENCE, (match: string, decimal?: string, hex?: string, named?: string, at?: number) => {
    const offset = base + (at ?? 0);
    if (decimal !== undefined || hex !== undefined) {
      const value = decimal !== undefined ? Number(decimal) : parseInt(hex ?? "", 16);
      if (!isValidCodePoint(value)) return fail("xml_invalid_character", offset);
      return String.fromCodePoint(value);
    }
    if (named === undefined) return fail("xml_malformed", offset);
    const decoded = NAMED_ENTITIES[named];
    if (decoded === undefined) return fail("xml_unknown_entity", offset);
    return decoded;
  });
}

const LENIENT_REFERENCE = /&(?:#([0-9]+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));/g;

/**
 * Décode les cinq entités nommées et les références numériques valides, et laisse tout le reste tel quel. Réservé aux
 * valeurs de feuille d'un OFX 1.x (SGML), où une esperluette nue est courante ; jamais utilisé par `readXml`.
 */
export function decodeReferencesLeniently(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(LENIENT_REFERENCE, (match: string, decimal?: string, hex?: string, named?: string) => {
    if (named !== undefined) return NAMED_ENTITIES[named] ?? match;
    const value = decimal !== undefined ? Number(decimal) : parseInt(hex ?? "", 16);
    return isValidCodePoint(value) ? String.fromCodePoint(value) : match;
  });
}

function collapse(parts: readonly string[]): string {
  return parts.join("").replace(/\s+/g, " ").trim();
}

/** Fin d'une balise ouvrante : premier `>` hors guillemets, ou -1. */
function findTagEnd(input: string, from: number): number {
  let quote = "";
  const limit = Math.min(input.length, from + XML_MAX_TAG_LENGTH + 1);
  for (let j = from; j < limit; j += 1) {
    const ch = input[j];
    if (quote !== "") {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return j;
    }
  }
  return limit === input.length ? -1 : -2;
}

/**
 * Lit un document XML et retourne sa racine. Toute erreur est une `BankParseError` (code, ligne, élément).
 * Aucun chemin de ce module ne lit un fichier, une URL ou une ressource externe.
 */
export function readXml(input: string): XmlNode {
  const forbidden = FORBIDDEN_DECLARATION.exec(input);
  if (forbidden !== null) {
    throw new BankParseError("xml_forbidden_declaration", { line: lineOfOffset(input, forbidden.index) });
  }

  // Ligne des balises ouvrantes, comptée de façon incrémentale (offsets croissants) : lecture linéaire.
  let nextNewline = input.indexOf("\n");
  let currentLine = 1;
  const lineAt = (offset: number): number => {
    while (nextNewline !== -1 && nextNewline < offset) {
      currentLine += 1;
      nextNewline = input.indexOf("\n", nextNewline + 1);
    }
    return currentLine;
  };

  const stack: OpenFrame[] = [];
  let root: XmlNode | null = null;
  let elementCount = 0;

  const openElementName = (): string | undefined => {
    const top = stack[stack.length - 1];
    return top === undefined ? undefined : top.node.name.slice(0, ELEMENT_NAME_MAX);
  };
  const failAt = (code: BankParseErrorCode, offset: number): never => {
    const element = openElementName();
    throw new BankParseError(code, {
      line: lineOfOffset(input, offset),
      ...(element === undefined ? {} : { element }),
    });
  };

  const pushText = (raw: string, offset: number): void => {
    if (raw === "") return;
    const top = stack[stack.length - 1];
    if (top === undefined) {
      if (/\S/.test(raw)) failAt("xml_malformed", offset);
      return;
    }
    top.parts.push(decodeEntities(raw, failAt, offset));
  };

  let i = 0;
  while (i < input.length) {
    const lt = input.indexOf("<", i);
    if (lt === -1) {
      pushText(input.slice(i), i);
      break;
    }
    pushText(input.slice(i, lt), i);

    if (input.startsWith("<!--", lt)) {
      const end = input.indexOf("-->", lt + 4);
      if (end === -1) failAt("xml_malformed", lt);
      i = end + 3;
    } else if (input.startsWith("<![CDATA[", lt)) {
      const end = input.indexOf("]]>", lt + 9);
      const top = stack[stack.length - 1];
      if (end === -1 || top === undefined) failAt("xml_malformed", lt);
      top?.parts.push(input.slice(lt + 9, end));
      i = end + 3;
    } else if (input.startsWith("<?", lt)) {
      const end = input.indexOf("?>", lt + 2);
      if (end === -1) failAt("xml_malformed", lt);
      i = end + 2;
    } else if (input.startsWith("<!", lt)) {
      return failAt("xml_malformed", lt);
    } else if (input.startsWith("</", lt)) {
      const end = input.indexOf(">", lt + 2);
      if (end === -1) failAt("xml_malformed", lt);
      const top = stack[stack.length - 1];
      if (top === undefined || input.slice(lt + 2, end).trim() !== top.qualifiedName) failAt("xml_malformed", lt);
      stack.pop();
      if (top !== undefined) top.node.text = collapse(top.parts);
      i = end + 1;
    } else {
      const end = findTagEnd(input, lt + 1);
      if (end === -2) failAt("xml_too_complex", lt);
      if (end === -1) failAt("xml_malformed", lt);
      let body = input.slice(lt + 1, end);
      const selfClosing = body.endsWith("/");
      if (selfClosing) body = body.slice(0, -1);

      const nameMatch = /^[^\s/>]+/.exec(body);
      if (nameMatch === null) failAt("xml_malformed", lt);
      const qualifiedName = nameMatch?.[0] ?? "";
      if (root !== null && stack.length === 0) failAt("xml_malformed", lt);

      elementCount += 1;
      if (elementCount > XML_MAX_ELEMENTS || stack.length >= XML_MAX_DEPTH) failAt("xml_too_complex", lt);

      const attrs: Record<string, string> = {};
      ATTRIBUTE.lastIndex = 0;
      const attributeText = body.slice(qualifiedName.length);
      for (let m = ATTRIBUTE.exec(attributeText); m !== null; m = ATTRIBUTE.exec(attributeText)) {
        const attrName = m[1] ?? "";
        if (attrName === "xmlns" || attrName.startsWith("xmlns:")) continue;
        attrs[localName(attrName)] = decodeEntities(m[2] ?? m[3] ?? "", failAt, lt);
      }

      const node: XmlNode = { name: localName(qualifiedName), attrs, children: [], text: "", line: lineAt(lt) };
      const parent = stack[stack.length - 1];
      if (parent !== undefined) parent.node.children.push(node);
      else root = node;
      if (!selfClosing) stack.push({ node, qualifiedName, parts: [] });
      i = end + 1;
    }
  }

  if (stack.length > 0) failAt("xml_malformed", input.length);
  if (root === null) throw new BankParseError("xml_malformed", { line: lineOfOffset(input, input.length) });
  return root;
}

/** Premier enfant direct portant ce nom local. */
export function child(node: XmlNode, name: string): XmlNode | undefined {
  return node.children.find((candidate) => candidate.name === name);
}

/** Tous les enfants directs portant ce nom local. */
export function childrenNamed(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter((candidate) => candidate.name === name);
}

/** Descend par chemin `A/B/C` (premier élément trouvé à chaque étape). */
export function path(node: XmlNode, route: string): XmlNode | undefined {
  let current: XmlNode | undefined = node;
  for (const step of route.split("/")) {
    if (current === undefined) return undefined;
    current = child(current, step);
  }
  return current;
}

/** Texte d'un nœud, chaîne vide s'il est absent. */
export function textOf(node: XmlNode | undefined): string {
  return node === undefined ? "" : node.text;
}
