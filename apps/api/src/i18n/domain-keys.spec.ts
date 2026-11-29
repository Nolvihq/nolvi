import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  LEGAL_IDENTITY_INCOMPLETE_KEY,
  LEGAL_IDENTITY_INCOMPLETE_MESSAGE,
  TIME_ENTRY_ERROR_KEYS,
  TIME_ENTRY_ERRORS,
  TIMER_ERROR_KEYS,
  TIMER_ERRORS,
} from "@kessel/shared";

// Les clés `domain.*` des constantes partagées ne sont pas des littéraux `i18nKey:` : la garde de racine ne les voit
// pas. Cette spec prouve que chacune existe en fr et en en, et que le français du catalogue est octet pour octet
// celui de la constante (un client français reçoit donc le même corps qu'avant).

const here = dirname(fileURLToPath(import.meta.url));
type Catalogue = Record<string, Record<string, string>>;
const read = (lang: "fr" | "en"): Catalogue => JSON.parse(readFileSync(join(here, lang, "domain.json"), "utf8")) as Catalogue;
const fr = read("fr");
const en = read("en");

function lookup(catalogue: Catalogue, key: string): string | undefined {
  const [file, group, name] = key.split(".");
  return file === "domain" && group && name ? catalogue[group]?.[name] : undefined;
}

const COMPANIONS: ReadonlyArray<[string, Record<string, string>, Record<string, string>]> = [
  ["TIMER_ERRORS", TIMER_ERRORS, TIMER_ERROR_KEYS],
  ["TIME_ENTRY_ERRORS", TIME_ENTRY_ERRORS, TIME_ENTRY_ERROR_KEYS],
  ["LEGAL_IDENTITY_INCOMPLETE", { MESSAGE: LEGAL_IDENTITY_INCOMPLETE_MESSAGE }, { MESSAGE: LEGAL_IDENTITY_INCOMPLETE_KEY }],
];

describe("clés domain.* des constantes partagées", () => {
  it.each(COMPANIONS)("%s : mêmes propriétés que la table de clés", (_name, messages, keys) => {
    expect(Object.keys(keys).sort()).toEqual(Object.keys(messages).sort());
  });

  it.each(COMPANIONS)("%s : le catalogue fr reprend la constante octet pour octet", (_name, messages, keys) => {
    for (const property of Object.keys(messages)) {
      expect(lookup(fr, keys[property] as string), keys[property]).toBe(messages[property]);
    }
  });

  it.each(COMPANIONS)("%s : le catalogue en traduit chaque clé, sans tiret long", (_name, _messages, keys) => {
    for (const key of Object.values(keys)) {
      const text = lookup(en, key);
      expect(text, key).toBeTypeOf("string");
      expect(text, key).not.toBe(lookup(fr, key));
      expect(text, key).not.toMatch(/[–—]/);
    }
  });
});

describe("catalogue domain.json", () => {
  const flatten = (catalogue: Catalogue): Map<string, string> =>
    new Map(Object.entries(catalogue).flatMap(([group, entries]) => Object.entries(entries).map(([name, text]) => [`${group}.${name}`, text] as const)));
  const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1] as string).sort();

  it("fr et en portent les mêmes clés et les mêmes arguments", () => {
    const frFlat = flatten(fr);
    const enFlat = flatten(en);
    expect([...enFlat.keys()].sort()).toEqual([...frFlat.keys()].sort());
    for (const [key, text] of frFlat) expect(placeholders(enFlat.get(key) as string), key).toEqual(placeholders(text));
  });

  it("le français du statut de projet et de la transition garde ses arguments", () => {
    expect(lookup(fr, "domain.projects.target_status_not_allowed")).toContain("{status}");
    expect(lookup(fr, "domain.time_entry.transition_not_allowed")).toBe("Transition {from} -> {to} non autorisée.");
  });
});
