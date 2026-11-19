import { Injectable } from "@nestjs/common";
import type Decimal from "decimal.js";
import type { DateWindow } from "@kessel/shared";

@Injectable()
export class LegacyDepositsReadService {
  collectedByMonth(_orgId: string, _window: DateWindow): Promise<Map<string, Decimal>> {
    throw new Error("not implemented");
  }
}
