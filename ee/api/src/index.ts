// SPDX-License-Identifier: LicenseRef-Nolvi-EE
// Licensed under the Nolvi Enterprise License (see ee/LICENSE). Production use requires a valid license.
import { Module } from "@nestjs/common";
import type { EeEntry } from "@nolvi/edition";

// Aucune fonction payante ne livre dans cette version : le module est vide à dessein. Il prouve que ee/ implémente
// le point d'extension libre (EeEntry) et passe par le vrai build. Import de type seulement (D5) : aucun singleton du
// libre n'est dupliqué dans ee.js.
@Module({})
class EnterpriseModule {}

const entry: EeEntry = {
  createModule() {
    return { module: EnterpriseModule };
  },
};

export default entry;
