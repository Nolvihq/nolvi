import { describe, expect, it } from "vitest";
import { BankParseError, type BankParseErrorCode } from "./errors";
import { XML_MAX_DEPTH, XML_MAX_ELEMENTS, child, childrenNamed, path, readXml, textOf } from "./xml-reader";

// Lecteur XML sans DTD (BANK-06). Les charges hostiles sont construites ici, jamais stockées en fixtures.

function failureOf(text: string): BankParseError {
  try {
    readXml(text);
  } catch (error) {
    if (error instanceof BankParseError) return error;
    throw error;
  }
  throw new Error("readXml aurait dû refuser ce document");
}

function expectFailure(text: string, code: BankParseErrorCode): BankParseError {
  const error = failureOf(text);
  expect(error.code).toBe(code);
  return error;
}

describe("readXml : déclarations interdites (XXE, expansion d'entités)", () => {
  it("refuse une entité externe qui lit un fichier du serveur, avant toute lecture", () => {
    const xxe = `<?xml version="1.0"?>\n<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>\n<a>&xxe;</a>`;
    const error = expectFailure(xxe, "xml_forbidden_declaration");
    expect(error.line).toBe(2);
  });

  it("refuse un DOCTYPE seul, quelle que soit la casse", () => {
    expectFailure(`<!doctype a><a/>`, "xml_forbidden_declaration");
    expectFailure(`<a><!  ENTITY x "y"></a>`, "xml_forbidden_declaration");
  });

  it("refuse un milliard de rires en moins de 100 ms", () => {
    const laughs = [
      `<?xml version="1.0"?>`,
      `<!DOCTYPE lolz [`,
      `<!ENTITY lol "lol">`,
      `<!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">`,
      `<!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">`,
      `<!ENTITY lol4 "&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;">`,
      `]>`,
      `<lolz>&lol4;</lolz>`,
    ].join("\n");
    const start = performance.now();
    expectFailure(laughs, "xml_forbidden_declaration");
    expect(performance.now() - start).toBeLessThan(100);
  });
});

describe("readXml : entités et références", () => {
  it("refuse une entité inconnue (aucune DTD ne peut la définir)", () => {
    expectFailure(`<a>&unknown;</a>`, "xml_unknown_entity");
  });

  it("refuse une esperluette nue", () => {
    expectFailure(`<a>Dupont & fils</a>`, "xml_malformed");
  });

  it("refuse les références numériques invalides : zéro, substitut, hors plage", () => {
    expectFailure(`<a>&#0;</a>`, "xml_invalid_character");
    expectFailure(`<a>&#xD800;</a>`, "xml_invalid_character");
    expectFailure(`<a>&#x110000;</a>`, "xml_invalid_character");
    expectFailure(`<a>&#${"9".repeat(40)};</a>`, "xml_invalid_character");
  });

  it("décode les cinq entités nommées et les références décimales et hexadécimales", () => {
    const root = readXml(`<a>&amp; &lt; &gt; &quot; &apos; &#233; &#xE9;</a>`);
    expect(root.text).toBe(`& < > " ' é é`);
  });

  it("garde le contenu CDATA tel quel, sans décoder les entités qu'il contient", () => {
    const root = readXml(`<a><![CDATA[FA-2026-0001 & co <x> &amp;]]></a>`);
    expect(root.text).toBe("FA-2026-0001 & co <x> &amp;");
  });
});

describe("readXml : limites de taille", () => {
  it("refuse 100 éléments imbriqués", () => {
    const deep = "<a>".repeat(100) + "</a>".repeat(100);
    expectFailure(deep, "xml_too_complex");
    expect(XML_MAX_DEPTH).toBe(64);
  });

  it("accepte exactement la profondeur maximale", () => {
    const edge = "<a>".repeat(XML_MAX_DEPTH) + "</a>".repeat(XML_MAX_DEPTH);
    expect(readXml(edge).name).toBe("a");
  });

  it("refuse un document qui dépasse le nombre maximal d'éléments", () => {
    const flood = `<a>${"<b/>".repeat(XML_MAX_ELEMENTS)}</a>`;
    expectFailure(flood, "xml_too_complex");
  });

  it("refuse une balise démesurée sans la balayer en temps quadratique", () => {
    const start = performance.now();
    expectFailure(`<a ${"x".repeat(200_000)}="1"/>`, "xml_too_complex");
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("une balise juste sous la limite faite d'un long mot sans « = » est lue vite (T-05-16)", () => {
    const token = "x".repeat(65_000);
    const start = performance.now();
    const root = readXml(`<a ${token}/>`);
    expect(root.name).toBe("a");
    expect(root.attrs).toEqual({});
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("plusieurs balises de ce type dans un même fichier restent sous 2 s (T-05-16)", () => {
    const tag = `<i ${"x".repeat(65_000)}/>`;
    const start = performance.now();
    const root = readXml(`<r>${tag.repeat(5)}</r>`);
    expect(root.children).toHaveLength(5);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it("les attributs normaux restent lus à l'identique, guillemets simples ou doubles", () => {
    const root = readXml(`<a  b = "1" c='2'	d="3" xmlns:z="u" z:e="4"/>`);
    expect(root.attrs).toEqual({ b: "1", c: "2", d: "3", e: "4" });
  });

  it("lit un document plat de 5 Mo en moins de 2 s", () => {
    const item = `<i>${"x".repeat(40)}</i>`;
    const doc = `<r>${item.repeat(100_000)}</r>`;
    expect(doc.length).toBeGreaterThan(4_500_000);
    const start = performance.now();
    const root = readXml(doc);
    const elapsed = performance.now() - start;
    expect(root.children).toHaveLength(100_000);
    expect(elapsed).toBeLessThan(2000);
  });
});

describe("readXml : structure", () => {
  it("signale une balise mal fermée avec la ligne et le nom de l'élément ouvert", () => {
    const error = expectFailure(`<a>\n<c>ok</c>\n<b>x</a>`, "xml_malformed");
    expect(error.element).toBe("b");
    expect(error.line).toBe(3);
  });

  it("signale une racine jamais fermée", () => {
    expectFailure(`<a><b>x</b>`, "xml_malformed");
  });

  it("signale une balise fermante sans ouvrante", () => {
    expectFailure(`</a>`, "xml_malformed");
  });

  it("refuse deux racines et du texte hors de la racine", () => {
    expectFailure(`<a/><b/>`, "xml_malformed");
    expectFailure(`texte<a/>`, "xml_malformed");
  });

  it("refuse une balise jamais terminée", () => {
    expectFailure(`<a><b attr="x`, "xml_malformed");
  });

  it("lit les noms préfixés par leur partie locale et les attributs, sans les xmlns", () => {
    const root = readXml(`<ns:Document xmlns:ns="urn:x" xmlns="urn:y"><ns:Amt Ccy="EUR" other='a>b'>12.50</ns:Amt></ns:Document>`);
    expect(root.name).toBe("Document");
    expect(root.attrs).toEqual({});
    const amt = child(root, "Amt");
    expect(amt?.attrs).toEqual({ Ccy: "EUR", other: "a>b" });
    expect(textOf(amt)).toBe("12.50");
  });

  it("ignore commentaires et instructions de traitement", () => {
    const root = readXml(`<?xml version="1.0"?><?OFX OFXHEADER="200" VERSION="211"?><!-- note <b> --><a>x<!-- c -->y</a>`);
    expect(root.text).toBe("xy");
  });

  it("numérote les lignes des éléments et sait chercher par chemin", () => {
    const root = readXml(`<a>\n  <b>\n    <c>1</c>\n    <c>2</c>\n  </b>\n</a>`);
    expect(root.line).toBe(1);
    expect(path(root, "b/c")?.line).toBe(3);
    const inner = child(root, "b");
    expect(inner).toBeDefined();
    expect(childrenNamed(inner ?? root, "c").map((node) => node.line)).toEqual([3, 4]);
    expect(path(root, "b/zzz")).toBeUndefined();
    expect(textOf(undefined)).toBe("");
  });

  it("réduit les blancs du texte et gère un élément auto-fermant", () => {
    const root = readXml(`<a>  un \n  deux  <b/> trois </a>`);
    expect(root.text).toBe("un deux trois");
    expect(child(root, "b")?.children).toEqual([]);
  });

  it("n'ouvre jamais de fichier ni de réseau : aucune API d'E/S dans le lecteur", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./xml-reader.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/\bfetch\(|readFile|createReadStream|http\.get|https\.get/);
  });
});
