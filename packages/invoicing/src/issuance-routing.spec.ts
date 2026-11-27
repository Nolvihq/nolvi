import { describe, expect, it, vi } from "vitest";
import { InvoiceSource } from "@kessel/shared";
import {
  buildIssuanceData,
  type ClientIdentity,
  type IssueLineRow,
  type OrgIdentity,
} from "./invoice-issue.service";
import { readBuyerLegal, readSellerLegal } from "./legal-snapshot";

// Spec pure (G-07-15) : aucune base. `buildIssuanceData` n'utilise pas le client, mais le module qui l'exporte
// importe @kessel/db, dont le chargement exige DATABASE_URL : le client est neutralisé ici.
vi.mock("@kessel/db", () => ({}));

// Suite de la spec pure : Une surcharge de routage périmée n'est jamais figée à l'émission,
// le côté lecture dérive alors le SIREN nu (D-10), source du payload Factur-X.

const LINE: IssueLineRow = {
  id: "line-1",
  sourceType: InvoiceSource.MANUAL,
  timeEntryId: null,
  description: "Prestation",
  quantity: "1",
  unitPrice: "100",
  vatRate: "0.20",
  position: 0,
};

function org(routingAddress: string | null): OrgIdentity {
  return {
    name: "Vendeur SAS",
    vatNumber: "FR12345678901",
    country: "FR",
    vatRegime: "NORMAL",
    siret: "55210055400005",
    vatOnDebits: false,
    routingAddress,
    legalStreet: "1 rue de la Paix",
    legalPostalCode: "75002",
    legalCity: "Paris",
    legalCountry: "FR",
    defaultLocale: "fr",
  };
}

function client(routingAddress: string | null): ClientIdentity {
  return {
    name: "Client SA",
    siren: "732829320",
    isPublicEntity: false,
    routingAddress,
    country: "FR",
    street: "10 avenue des Champs",
    postalCode: "75008",
    city: "Paris",
    serviceCode: null,
  };
}

function issue(orgRouting: string | null, clientRouting: string | null) {
  return buildIssuanceData({
    lines: [LINE],
    org: org(orgRouting),
    client: client(clientRouting),
    series: "FA",
    year: 2026,
    next: 1,
  });
}

describe("buildIssuanceData : surcharge de routage figée à l'émission", () => {
  it("ne fige pas une surcharge périmée et la lecture dérive le SIREN nu des deux côtés", () => {
    // Arrange : surcharges d'un autre SIREN, écrites hors validation de sauvegarde.
    // Act
    const data = issue("999999999_OLD", "552100554_OLD");

    // Assert
    expect(data.sellerSnapshot.routingAddress).toBeNull();
    expect(data.buyerSnapshot?.routingAddress).toBeNull();
    expect(readSellerLegal(data.sellerSnapshot).routingAddress).toBe("552100554");
    expect(readBuyerLegal(data.buyerSnapshot).routingAddress).toBe("732829320");
  });

  it("fige telle quelle une surcharge valide et la lecture la renvoie inchangée", () => {
    // Arrange / Act
    const data = issue("552100554_FACT", "732829320_ACHATS");

    // Assert
    expect(data.sellerSnapshot.routingAddress).toBe("552100554_FACT");
    expect(data.buyerSnapshot?.routingAddress).toBe("732829320_ACHATS");
    expect(readSellerLegal(data.sellerSnapshot).routingAddress).toBe("552100554_FACT");
    expect(readBuyerLegal(data.buyerSnapshot).routingAddress).toBe("732829320_ACHATS");
  });

  it("fige null sans surcharge", () => {
    const data = issue(null, null);

    expect(data.sellerSnapshot.routingAddress).toBeNull();
    expect(data.buyerSnapshot?.routingAddress).toBeNull();
  });
});
