// @kessel/einvoicing : point d'export public du domaine einvoicing (transmission à la PA, Phase 6).
//
// Cœur PUR et testable : le port PaPort (frontière à faker) + son jeton DI, le statut grossier dérivé
// des événements de la PA (applyEvent) et le faux adaptateur scripté. L'adaptateur réel SUPER PDP (SuperPdpAdapter) vient du plan 06-07.

export * from "./pa-port";
export * from "./status-map";
export * from "./fake-pa.adapter";
export * from "./superpdp/superpdp.adapter";
export { toPaEvent } from "./superpdp/superpdp-events";
