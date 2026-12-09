import { Module } from "@nestjs/common";

// Fixture de tests/ee-load.spec.ts : tient lieu d'entrée ee (ee/api/src/index.ts). Le spec la copie dans un arbre
// temporaire, `buildEeIfPresent` la compile en ee.js. Le marqueur de premier niveau prouve qu'ee.js a été évalué :
// il reste absent tant que la clé est refusée.
(globalThis as { __nolviEeEvaluated?: boolean }).__nolviEeEvaluated = true;

@Module({})
export class FixtureEnterpriseModule {}

export default {
  createModule() {
    return { module: FixtureEnterpriseModule };
  },
};
