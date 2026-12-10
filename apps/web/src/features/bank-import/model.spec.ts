import { describe, expect, it } from "vitest";
import { BANK_FILE_MAX_BYTES } from "@nolvi/shared";
import { checkBankFile } from "./model";

// Contrôle du fichier de relevé avant envoi : taille et extension (le serveur reste l'autorité).

describe("checkBankFile", () => {
  it("refuse un fichier d'un octet de plus que la limite", () => {
    expect(checkBankFile({ name: "releve.csv", size: BANK_FILE_MAX_BYTES + 1 })).toEqual({
      ok: false,
      key: "too_large",
    });
  });

  it("accepte un fichier exactement à la limite", () => {
    expect(checkBankFile({ name: "releve.csv", size: BANK_FILE_MAX_BYTES })).toEqual({ ok: true });
  });

  it("refuse une extension hors liste", () => {
    expect(checkBankFile({ name: "releve.PDF", size: 1024 })).toEqual({ ok: false, key: "bad_extension" });
  });

  it("refuse un nom sans extension", () => {
    expect(checkBankFile({ name: "releve", size: 1024 })).toEqual({ ok: false, key: "bad_extension" });
  });

  it.each(["Releve.CSV", "camt.xml", "export.ofx"])("accepte %s", (name) => {
    expect(checkBankFile({ name, size: 1024 })).toEqual({ ok: true });
  });
});
