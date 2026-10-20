import { stopHarness } from "./global-setup";

// Teardown UAT : arrêt propre du harness (voir stopHarness). Rien ne doit rester en vie après un run.
export default async function globalTeardown(): Promise<void> {
  await stopHarness();
}
