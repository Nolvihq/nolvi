import { describe, expect, it } from "vitest";
import {
  computeLegalChecklist,
  defaultDueDate,
  deriveRoutingAddress,
  deriveSiren,
  effectiveRoutingOverride,
  isFrenchLegalCountry,
  isValidRoutingAddress,
  isVatOnDebitsApplicable,
  LEGAL_IDENTITY_INCOMPLETE_MESSAGE,
  legalIdentityIncompleteBody,
  refreshStalePrefilledDueDate,
  withoutStaleRoutingRule,
  type LegalField,
  type LegalItemGroup,
  type LegalItemKind,
  type LegalScope,
} from "./legal-identity";

/** Item attendu : kind et group sont toujours posés explicitement par la règle. */
function item(
  scope: LegalScope,
  field: LegalField,
  kind: LegalItemKind = "missing",
  group: LegalItemGroup = "legal",
) {
  return { scope, field, kind, group };
}

const FULL_SELLER = {
  siret: "55210055400005",
  legalStreet: "1 rue de la Paix",
  legalPostalCode: "75002",
  legalCity: "Paris",
  legalCountry: "FR",
};

const FULL_FR_BUYER = {
  siren: "732829320",
  country: "FR",
  street: "10 avenue des Champs",
  postalCode: "75008",
  city: "Paris",
};

describe("computeLegalChecklist (D-08, D-09)", () => {
  it("retourne [] pour une org complète et un client FR complet avec siren", () => {
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER)).toEqual([]);
  });

  it("org null : 5 champs vendeur manquants dans l'ordre", () => {
    const missing = computeLegalChecklist(null, FULL_FR_BUYER);
    expect(missing).toEqual([
      item("seller", "siret"),
      item("seller", "legalStreet"),
      item("seller", "legalPostalCode"),
      item("seller", "legalCity"),
      item("seller", "legalCountry"),
    ]);
  });

  it("D-02 : ancien SIREN à 9 chiffres côté vendeur = siret invalide (présent mais pas 14 chiffres)", () => {
    const missing = computeLegalChecklist({ ...FULL_SELLER, siret: "552100554" }, FULL_FR_BUYER);
    expect(missing).toEqual([item("seller", "siret", "invalid")]);
  });

  it("siret vendeur avec espaces accepté comme 14 chiffres", () => {
    expect(computeLegalChecklist({ ...FULL_SELLER, siret: "552 100 554 00005" }, FULL_FR_BUYER)).toEqual([]);
  });

  it("champ composé d'espaces = manquant", () => {
    const missing = computeLegalChecklist({ ...FULL_SELLER, legalCity: "   " }, FULL_FR_BUYER);
    expect(missing).toContainEqual(item("seller", "legalCity"));
  });

  it("client null : une seule entrée buyer client", () => {
    const missing = computeLegalChecklist(FULL_SELLER, null);
    expect(missing).toEqual([item("buyer", "client")]);
  });

  it("client FR sans siren : siren manquant", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, siren: null });
    expect(missing).toEqual([item("buyer", "siren")]);
  });

  it("pays 'fr' en minuscules avec espaces sans siren : siren manquant", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: " fr ", siren: null });
    expect(missing).toContainEqual(item("buyer", "siren"));
  });

  it("WR-09 : pays 'France' ou 'FRA' (libellé / ISO3) sans siren : siren manquant", () => {
    expect(computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: "France", siren: null })).toContainEqual(
      item("buyer", "siren"),
    );
    expect(computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: "FRA", siren: null })).toContainEqual(
      item("buyer", "siren"),
    );
  });

  it("pays null sans siren : siren manquant (défaut FR)", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: null, siren: null });
    expect(missing).toContainEqual(item("buyer", "siren"));
  });

  it("client étranger (BE) sans siren, adresse complète : aucun manquant", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: "BE", siren: null });
    expect(missing).toEqual([]);
  });

  it("client FR sans street/postalCode/city : 3 entrées buyer", () => {
    const missing = computeLegalChecklist(FULL_SELLER, {
      ...FULL_FR_BUYER,
      street: null,
      postalCode: "",
      city: "  ",
    });
    expect(missing).toEqual([
      item("buyer", "street"),
      item("buyer", "postalCode"),
      item("buyer", "city"),
    ]);
  });

  it("pays vide : country manquant et siren exigé", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: "", siren: null });
    expect(missing).toContainEqual(item("buyer", "country"));
    expect(missing).toContainEqual(item("buyer", "siren"));
  });

  it("ne mute pas les entrées", () => {
    const seller = Object.freeze({ ...FULL_SELLER });
    const buyer = Object.freeze({ ...FULL_FR_BUYER });
    expect(() => computeLegalChecklist(seller, buyer)).not.toThrow();
  });
});

describe("computeLegalChecklist : entité publique (D-04, D-11)", () => {
  it("client FR public avec SIREN 9 chiffres : siret manquant (et pas siren)", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, isPublicEntity: true, siren: "552100554" });
    expect(missing).toEqual([item("buyer", "siret")]);
  });

  it("client FR public avec siren vide : siret seul", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, isPublicEntity: true, siren: "" });
    expect(missing).toEqual([item("buyer", "siret")]);
  });

  it("client FR public avec SIRET 14 chiffres : rien", () => {
    expect(
      computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, isPublicEntity: true, siren: "73282932000009" }),
    ).toEqual([]);
  });

  it("client BE public sans siren : dispensé (D-11)", () => {
    expect(
      computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: "BE", isPublicEntity: true, siren: null }),
    ).toEqual([]);
  });
});

describe("computeLegalChecklist : facture (D-12, D-14)", () => {
  it("sans 3e argument : aucun item invoice", () => {
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER)).toEqual([]);
  });

  it("catégorie nulle : invoice operationCategory en dernier", () => {
    const missing = computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, siren: null }, { operationCategory: null });
    expect(missing).toEqual([
      item("buyer", "siren"),
      item("invoice", "operationCategory"),
    ]);
  });

  it("client null + catégorie nulle : items facture ajoutés quand même", () => {
    expect(computeLegalChecklist(FULL_SELLER, null, { operationCategory: null })).toEqual([
      item("buyer", "client"),
      item("invoice", "operationCategory"),
    ]);
  });

  it("catégorie SERVICES : aucun item invoice", () => {
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, { operationCategory: "SERVICES" })).toEqual([]);
  });
});

describe("computeLegalChecklist : échéance (D-16, tracer)", () => {
  const withInvoice = (invoice: Parameters<typeof computeLegalChecklist>[2]) =>
    computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, invoice);

  it("dueDate : échéance requise et vide = item dueDate missing legal", () => {
    expect(withInvoice({ operationCategory: "SERVICES", requireDueDate: true, dueDate: null })).toEqual([
      item("invoice", "dueDate"),
    ]);
    expect(withInvoice({ operationCategory: "SERVICES", requireDueDate: true, dueDate: "  " })).toEqual([
      item("invoice", "dueDate"),
    ]);
  });

  it("dueDate : échéance non requise (acompte payé, net 0) = aucun item", () => {
    expect(withInvoice({ operationCategory: "SERVICES", requireDueDate: false, dueDate: null })).toEqual([]);
  });

  it("dueDate : opt-in, sans requireDueDate aucun item", () => {
    expect(withInvoice({ operationCategory: "SERVICES" })).toEqual([]);
  });

  it("dueDate : échéance renseignée = aucun item", () => {
    expect(withInvoice({ operationCategory: "SERVICES", requireDueDate: true, dueDate: "2027-01-15" })).toEqual([]);
  });

  it("dueDate : arrive après la catégorie d'opération", () => {
    expect(withInvoice({ operationCategory: null, requireDueDate: true, dueDate: null })).toEqual([
      item("invoice", "operationCategory"),
      item("invoice", "dueDate"),
    ]);
  });

  it("clé operationCategory absente : pas d'item catégorie (brouillon d'acompte, U-08)", () => {
    expect(withInvoice({ requireDueDate: true, dueDate: "2027-01-15" })).toEqual([]);
    expect(withInvoice({ operationCategory: null })).toEqual([item("invoice", "operationCategory")]);
  });
});

describe("computeLegalChecklist : règles du groupe legal (D-06, D-07)", () => {
  it("SIRET vendeur présent mais pas 14 chiffres = invalid, vide = missing", () => {
    expect(computeLegalChecklist({ ...FULL_SELLER, siret: "123" }, FULL_FR_BUYER)).toEqual([
      item("seller", "siret", "invalid"),
    ]);
    expect(computeLegalChecklist({ ...FULL_SELLER, siret: "" }, FULL_FR_BUYER)).toEqual([item("seller", "siret")]);
    expect(computeLegalChecklist({ ...FULL_SELLER, siret: "ABC" }, FULL_FR_BUYER)).toEqual([
      item("seller", "siret", "invalid"),
    ]);
  });

  it("vatNumber : régime NORMAL sans numéro = missing, autres régimes ou régime absent = rien (A5)", () => {
    expect(computeLegalChecklist({ ...FULL_SELLER, vatRegime: "NORMAL", vatNumber: null }, FULL_FR_BUYER)).toEqual([
      item("seller", "vatNumber"),
    ]);
    expect(
      computeLegalChecklist({ ...FULL_SELLER, vatRegime: "NORMAL", vatNumber: "FR12345678901" }, FULL_FR_BUYER),
    ).toEqual([]);
    for (const vatRegime of ["FRANCHISE", "INTRACOM", null, undefined]) {
      expect(computeLegalChecklist({ ...FULL_SELLER, vatRegime, vatNumber: null }, FULL_FR_BUYER)).toEqual([]);
    }
    expect(computeLegalChecklist({ ...FULL_SELLER, vatNumber: null }, FULL_FR_BUYER)).toEqual([]);
  });

  it("routingAddress vendeur : surcharge d'un autre SIREN = invalid, vide ou valide = rien", () => {
    expect(computeLegalChecklist({ ...FULL_SELLER, routingAddress: "999999999_X" }, FULL_FR_BUYER)).toEqual([
      item("seller", "routingAddress", "invalid"),
    ]);
    expect(computeLegalChecklist({ ...FULL_SELLER, routingAddress: "  " }, FULL_FR_BUYER)).toEqual([]);
    expect(computeLegalChecklist({ ...FULL_SELLER, routingAddress: "552100554_FACT" }, FULL_FR_BUYER)).toEqual([]);
  });

  it("routingAddress acheteur : ne commence pas par son SIREN = invalid legal", () => {
    expect(computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, routingAddress: "552100554_X" })).toEqual([
      item("buyer", "routingAddress", "invalid"),
    ]);
    expect(computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, routingAddress: "732829320_X" })).toEqual([]);
    expect(computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, routingAddress: null })).toEqual([]);
  });

  it("G-07-16 vendeur : SIRET vide et surcharge = seulement le SIRET manquant, jamais routingAddress en plus", () => {
    for (const siret of [null, "", "   "]) {
      expect(computeLegalChecklist({ ...FULL_SELLER, siret, routingAddress: "999999999_X" }, FULL_FR_BUYER)).toEqual([
        item("seller", "siret"),
      ]);
    }
  });

  it("G-07-16 acheteur : SIREN vide et surcharge = seulement le SIREN (ou SIRET public) manquant", () => {
    expect(computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, siren: "", routingAddress: "552100554_X" })).toEqual([
      item("buyer", "siren"),
    ]);
    expect(
      computeLegalChecklist(FULL_SELLER, {
        ...FULL_FR_BUYER,
        siren: null,
        isPublicEntity: true,
        routingAddress: "552100554_X",
      }),
    ).toEqual([item("buyer", "siret")]);
    expect(
      computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: "DE", siren: null, routingAddress: "552100554_X" }),
    ).toEqual([]);
  });

  it("lines : brouillon sans ligne = missing, lineCount absent ou positif = rien", () => {
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, { lineCount: 0 })).toEqual([item("invoice", "lines")]);
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, { lineCount: undefined })).toEqual([]);
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, { lineCount: 2 })).toEqual([]);
  });

  it("ordre : vendeur, acheteur, facture", () => {
    const missing = computeLegalChecklist(
      { ...FULL_SELLER, siret: "1", vatRegime: "NORMAL", vatNumber: null },
      { ...FULL_FR_BUYER, street: null },
      { operationCategory: null, lineCount: 0, requireDueDate: true, dueDate: null },
    );
    expect(missing).toEqual([
      item("seller", "siret", "invalid"),
      item("seller", "vatNumber"),
      item("buyer", "street"),
      item("invoice", "operationCategory"),
      item("invoice", "lines"),
      item("invoice", "dueDate"),
    ]);
  });

  it("opt-in : les formes d'appel des appelants existants donnent la liste d'avant la phase", () => {
    // Avoir, acompte, readiness de proposition, checklist de premier lancement, fiche organisation, émission.
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER)).toEqual([]);
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, { operationCategory: "GOODS" })).toEqual([]);
    expect(computeLegalChecklist(null, { ...FULL_FR_BUYER, siren: null })).toEqual([
      item("seller", "siret"),
      item("seller", "legalStreet"),
      item("seller", "legalPostalCode"),
      item("seller", "legalCity"),
      item("seller", "legalCountry"),
      item("buyer", "siren"),
    ]);
    expect(computeLegalChecklist(null, null)).toEqual([
      item("seller", "siret"),
      item("seller", "legalStreet"),
      item("seller", "legalPostalCode"),
      item("seller", "legalCity"),
      item("seller", "legalCountry"),
      item("buyer", "client"),
    ]);
    // Des options vides n'ajoutent aucun item.
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, { operationCategory: "SERVICES" }, {})).toEqual([]);
  });
});

describe("computeLegalChecklist : groupe transmission (D-08)", () => {
  const rules = { transmissionRules: true, today: "2026-12-10" };
  const due = (dueDate: string, requireDueDate = true) => ({ operationCategory: "SERVICES", requireDueDate, dueDate });
  const stale = item("invoice", "dueDate", "invalid", "transmission");

  it("R9 : échéance avant le jour d'émission = invalid transmission", () => {
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, due("2026-12-01"), rules)).toEqual([stale]);
  });

  it("R9 : échéance non requise (acompte), règles désactivées ou today absent = rien", () => {
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, due("2026-12-01", false), rules)).toEqual([]);
    expect(
      computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, due("2026-12-01"), { ...rules, transmissionRules: false }),
    ).toEqual([]);
    expect(
      computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, due("2026-12-01"), { transmissionRules: true }),
    ).toEqual([]);
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, due("2026-12-01"))).toEqual([]);
  });

  it("R9 : échéance égale au jour d'émission = rien (BR-FR-CO-07)", () => {
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, due("2026-12-10"), rules)).toEqual([]);
  });

  it("R9 : timestamp ISO comparé sur ses 10 premiers caractères", () => {
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, due("2026-12-01T00:00:00.000Z"), rules)).toEqual([
      stale,
    ]);
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, due("2026-12-10T23:59:59.000Z"), rules)).toEqual([]);
  });

  it("R10 : SIREN acheteur FR non public avec mauvaise clé de contrôle = invalid transmission", () => {
    const buyer = { ...FULL_FR_BUYER, siren: "552100555" };
    expect(computeLegalChecklist(FULL_SELLER, buyer, undefined, rules)).toEqual([
      item("buyer", "siren", "invalid", "transmission"),
    ]);
    expect(computeLegalChecklist(FULL_SELLER, buyer, undefined, { transmissionRules: false })).toEqual([]);
    expect(computeLegalChecklist(FULL_SELLER, buyer)).toEqual([]);
  });

  it("R10 : acheteur public, étranger, SIREN vide ou valide non signalés en transmission", () => {
    const publicBuyer = { ...FULL_FR_BUYER, isPublicEntity: true, siren: "73282932000009" };
    expect(computeLegalChecklist(FULL_SELLER, publicBuyer, undefined, rules)).toEqual([]);
    expect(
      computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, country: "BE", siren: "552100555" }, undefined, rules),
    ).toEqual([]);
    expect(computeLegalChecklist(FULL_SELLER, { ...FULL_FR_BUYER, siren: null }, undefined, rules)).toEqual([
      item("buyer", "siren"),
    ]);
    expect(computeLegalChecklist(FULL_SELLER, FULL_FR_BUYER, undefined, rules)).toEqual([]);
  });

  it("les items transmission viennent après tous les items legal", () => {
    const missing = computeLegalChecklist(
      FULL_SELLER,
      { ...FULL_FR_BUYER, siren: "552100555" },
      { operationCategory: null, requireDueDate: true, dueDate: "2026-12-01" },
      rules,
    );
    expect(missing).toEqual([
      item("invoice", "operationCategory"),
      stale,
      item("buyer", "siren", "invalid", "transmission"),
    ]);
  });
});

describe("deriveSiren / deriveRoutingAddress (D-01, D-10)", () => {
  it("deriveSiren prend les 9 premiers chiffres", () => {
    expect(deriveSiren("55210055400005")).toBe("552100554");
    expect(deriveSiren("552 100 554")).toBe("552100554");
    expect(deriveSiren("1234")).toBeNull();
    expect(deriveSiren(null)).toBeNull();
    expect(deriveSiren(undefined)).toBeNull();
  });

  it("deriveRoutingAddress : SIREN nu par défaut, surcharge sinon", () => {
    expect(deriveRoutingAddress({ siren: "55210055400005" })).toBe("552100554");
    expect(deriveRoutingAddress({ siren: "552100554", override: "  552100554_FACT  " })).toBe("552100554_FACT");
    expect(deriveRoutingAddress({ siren: "552100554", override: "" })).toBe("552100554");
    expect(deriveRoutingAddress({ siren: null })).toBeNull();
  });
});

describe("isValidRoutingAddress (BR-FR-21/22/23)", () => {
  it("accepte SIREN_suffixes (2 max)", () => {
    expect(isValidRoutingAddress("552100554_55210055400005", "552100554")).toBe(true);
    expect(isValidRoutingAddress("552100554_a_b", "552100554")).toBe(true);
    expect(isValidRoutingAddress("552100554", "552100554")).toBe(true);
  });

  it("refuse 3 suffixes, préfixe Peppol, autre SIREN, trop long, siren null", () => {
    expect(isValidRoutingAddress("552100554_a_b_c", "552100554")).toBe(false);
    expect(isValidRoutingAddress("iso6523-actorid-upis::0225:552100554", "552100554")).toBe(false);
    expect(isValidRoutingAddress("732829320_X", "552100554")).toBe(false);
    expect(isValidRoutingAddress(`552100554_${"a".repeat(116)}`, "552100554")).toBe(false);
    expect(isValidRoutingAddress("552100554_X", null)).toBe(false);
  });
});

describe("isFrenchLegalCountry", () => {
  it("vide/null = FR, alias FR/FRA/FRANCE", () => {
    expect(isFrenchLegalCountry(null)).toBe(true);
    expect(isFrenchLegalCountry("")).toBe(true);
    expect(isFrenchLegalCountry("fra")).toBe(true);
    expect(isFrenchLegalCountry("BE")).toBe(false);
  });
});

describe("isVatOnDebitsApplicable (D-09)", () => {
  const base = { vatOnDebits: true, vatRegime: "NORMAL", operationCategory: "SERVICES" };

  it("vrai pour SERVICES et MIXED en NORMAL avec option active", () => {
    expect(isVatOnDebitsApplicable(base)).toBe(true);
    expect(isVatOnDebitsApplicable({ ...base, operationCategory: "MIXED" })).toBe(true);
  });

  it("faux pour GOODS, catégorie nulle, autre régime, option inactive", () => {
    expect(isVatOnDebitsApplicable({ ...base, operationCategory: "GOODS" })).toBe(false);
    expect(isVatOnDebitsApplicable({ ...base, operationCategory: null })).toBe(false);
    expect(isVatOnDebitsApplicable({ ...base, vatRegime: "FRANCHISE" })).toBe(false);
    expect(isVatOnDebitsApplicable({ ...base, vatRegime: "INTRACOM" })).toBe(false);
    expect(isVatOnDebitsApplicable({ ...base, vatRegime: null })).toBe(false);
    expect(isVatOnDebitsApplicable({ ...base, vatOnDebits: false })).toBe(false);
    expect(isVatOnDebitsApplicable({ ...base, vatOnDebits: null })).toBe(false);
  });
});

describe("legalIdentityIncompleteBody", () => {
  it("construit le corps 400 structuré", () => {
    const missing = [{ scope: "seller" as const, field: "siret" as const }];
    expect(legalIdentityIncompleteBody(missing)).toEqual({
      statusCode: 400,
      error: "Bad Request",
      message: LEGAL_IDENTITY_INCOMPLETE_MESSAGE,
      code: "LEGAL_IDENTITY_INCOMPLETE",
      missing,
    });
  });
});

describe("échéance préremplie périmée (D-16, WR-01)", () => {
  const created = new Date("2026-01-10T09:00:00.000Z");
  const issuedAt = new Date("2026-03-20T09:00:00.000Z");

  it("defaultDueDate : jour de Paris + 30 jours à minuit UTC", () => {
    expect(defaultDueDate(created).toISOString()).toBe("2026-02-09T00:00:00.000Z");
  });

  it("un préremplissage intact devenu passé suit le jour d'émission", () => {
    const stale = defaultDueDate(created);
    expect(refreshStalePrefilledDueDate(created, stale, issuedAt)?.toISOString()).toBe("2026-04-19T00:00:00.000Z");
  });

  it("un préremplissage intact encore dans le futur suit aussi le jour d'émission (délai de 30 jours complet)", () => {
    // Émis 25 jours après la création : sans recalcul, il resterait 5 jours d'échéance.
    const issuedLater = new Date("2026-02-04T09:00:00.000Z");
    expect(refreshStalePrefilledDueDate(created, defaultDueDate(created), issuedLater)?.toISOString()).toBe(
      "2026-03-06T00:00:00.000Z",
    );
    // Dernier jour avant l'expiration du préremplissage (29 jours après la création).
    expect(
      refreshStalePrefilledDueDate(created, defaultDueDate(created), new Date("2026-02-08T09:00:00.000Z"))?.toISOString(),
    ).toBe("2026-03-10T00:00:00.000Z");
  });

  it("émis le jour de la création, le préremplissage est conservé (null)", () => {
    expect(refreshStalePrefilledDueDate(created, defaultDueDate(created), new Date("2026-01-10T20:00:00.000Z"))).toBeNull();
  });

  it("une échéance saisie dans le futur (différente du préremplissage) n'est jamais modifiée", () => {
    expect(refreshStalePrefilledDueDate(created, new Date("2026-06-30T00:00:00.000Z"), issuedAt)).toBeNull();
  });

  it("une échéance saisie (différente du préremplissage) n'est jamais modifiée, même passée", () => {
    expect(refreshStalePrefilledDueDate(created, new Date("2026-01-15T00:00:00.000Z"), issuedAt)).toBeNull();
  });

  it("sans échéance, rien à recalculer", () => {
    expect(refreshStalePrefilledDueDate(created, null, issuedAt)).toBeNull();
  });
});

describe("effectiveRoutingOverride (G-07-15)", () => {
  it("renvoie null pour une surcharge absente ou vide", () => {
    expect(effectiveRoutingOverride(null, "55210055400005")).toBeNull();
    expect(effectiveRoutingOverride(undefined, "55210055400005")).toBeNull();
    expect(effectiveRoutingOverride("   ", "55210055400005")).toBeNull();
  });

  it("renvoie null quand l'identifiant du porteur est vide", () => {
    expect(effectiveRoutingOverride("552100554_FACT", null)).toBeNull();
    expect(effectiveRoutingOverride("552100554_FACT", " ")).toBeNull();
  });

  it("renvoie null pour une surcharge périmée : autre SIREN, motif invalide, plus de 125 caractères", () => {
    expect(effectiveRoutingOverride("999999999_OLD", "55210055400005")).toBeNull();
    expect(effectiveRoutingOverride("552100554 FACT", "55210055400005")).toBeNull();
    expect(effectiveRoutingOverride(`552100554_${"A".repeat(120)}`, "55210055400005")).toBeNull();
  });

  it("renvoie la surcharge rognée quand elle est valide, un SIRET valant identifiant", () => {
    expect(effectiveRoutingOverride(" 552100554_FACT ", "55210055400005")).toBe("552100554_FACT");
    expect(effectiveRoutingOverride("732829320_X", "732829320")).toBe("732829320_X");
  });
});

describe("withoutStaleRoutingRule (WR-01)", () => {
  it("neutralise l'adresse de routage seulement, sans toucher au régime TVA, aux autres champs ni à l'entrée", () => {
    const row = { siret: "55210055400005", vatRegime: "NORMAL", routingAddress: "999999999_OLD" };

    const result = withoutStaleRoutingRule(row);

    expect(result).toEqual({ siret: "55210055400005", vatRegime: "NORMAL", routingAddress: null });
    expect(row.routingAddress).toBe("999999999_OLD");
  });

  it("une surcharge acheteur périmée ne produit plus de manque routingAddress", () => {
    const stale = { ...FULL_FR_BUYER, routingAddress: "111111111_OLD" };

    expect(computeLegalChecklist(FULL_SELLER, stale)).toContainEqual(item("buyer", "routingAddress", "invalid"));
    expect(computeLegalChecklist(FULL_SELLER, withoutStaleRoutingRule(stale))).toEqual([]);
  });

  it("une surcharge vendeur périmée ne bloque pas, mais un vendeur NORMAL sans numéro de TVA reste signalé (R5)", () => {
    const seller = withoutStaleRoutingRule({ ...FULL_SELLER, vatRegime: "NORMAL", routingAddress: "999999999_OLD" });

    expect(computeLegalChecklist(seller, FULL_FR_BUYER)).toEqual([item("seller", "vatNumber")]);
    expect(computeLegalChecklist({ ...seller, vatNumber: "FR96552100554" }, FULL_FR_BUYER)).toEqual([]);
  });
});
