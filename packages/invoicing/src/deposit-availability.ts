import type { forOrg } from "@kessel/db";
import type { AvailableDepositDto } from "@kessel/shared";

// Client transactionnel scopé org, tel que reçu par forOrg(orgId).$transaction(cb).
export type OrgTransaction = Parameters<Parameters<ReturnType<typeof forOrg>["$transaction"]>[0]>[0];

export async function listAvailableDeposits(
  _tx: OrgTransaction,
  _orgId: string,
  _projectId: string,
  _opts?: { excludeInvoiceId?: string },
): Promise<AvailableDepositDto[]> {
  throw new Error("not implemented");
}
