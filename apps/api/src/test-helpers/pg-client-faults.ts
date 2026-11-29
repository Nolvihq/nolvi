import pg from "pg";

// Aide de specs : remplace `pg.Client` par une sous-classe qui simule une panne de la connexion dédiée (hors pool).
// Les pools déjà construits gardent la classe d'origine. Nom volontairement hors `.spec.ts` : fichier d'aide.

export const FAULT_SECRET = "secret-de-connexion-postgres";
const FAULT_ERROR_CODE = "57P01";
export const CONNECT_ERROR_CODE = "ECONNREFUSED";

export type ClientFault = "error-after-connect" | "connect-fails";

export interface ClientFaultProbe {
  /** Écouteurs « error » présents quand `connect()` est appelé (null : `connect()` jamais appelé). */
  listenersAtConnect: number | null;
  /** Nombre d'appels à `end()` sur les clients créés pendant l'injection. */
  ended: number;
  restore: () => void;
}

type ConnectFn = pg.Client["connect"];
type EndFn = pg.Client["end"];

function fail(code: string): Error {
  return Object.assign(new Error(FAULT_SECRET), { code });
}

export function injectClientFault(fault: ClientFault): ClientFaultProbe {
  const RealClient = pg.Client;
  const probe: ClientFaultProbe = { listenersAtConnect: null, ended: 0, restore: () => undefined };

  // Les signatures de `pg` sont surchargées (rappel ou promesse) : on ne manipule ici que la forme promesse.
  const realConnect = RealClient.prototype.connect as unknown as (this: pg.Client) => Promise<void>;
  const realEnd = RealClient.prototype.end as unknown as (this: pg.Client) => Promise<void>;

  class FaultyClient extends RealClient {}
  FaultyClient.prototype.connect = async function connect(this: pg.Client): Promise<void> {
    probe.listenersAtConnect = this.listenerCount("error");
    if (fault === "connect-fails") throw fail(CONNECT_ERROR_CODE);
    await realConnect.call(this);
    // Émis seulement si un écouteur existe : sans lui, l'événement planterait le processus de test.
    setImmediate(() => {
      if (this.listenerCount("error") > 0) this.emit("error", fail(FAULT_ERROR_CODE));
    });
  } as unknown as ConnectFn;
  FaultyClient.prototype.end = function end(this: pg.Client): Promise<void> {
    probe.ended += 1;
    return realEnd.call(this);
  } as unknown as EndFn;

  const holder = pg as unknown as { Client: unknown };
  holder.Client = FaultyClient;
  probe.restore = () => {
    holder.Client = RealClient;
  };
  return probe;
}
