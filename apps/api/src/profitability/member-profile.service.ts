import { Injectable, NotFoundException } from "@nestjs/common";
import { forOrg } from "@kessel/db";
import type { MemberProfileDto, MemberProfileInput } from "@kessel/shared";
import { getMemberRole } from "../rbac/member-role";

type MemberProfileRow = {
  userId: string;
  weeklyCapacityHours: { toString(): string };
  costRate: { toString(): string } | null;
};

// MemberProfileService — capacité hebdo + coût interne d'un membre (PROFIT-03, D-12). Owner-only
// au contrôleur. Le coût interne est confidentiel : jamais journalisé.
@Injectable()
export class MemberProfileService {
  async upsert(orgId: string, userId: string, input: MemberProfileInput): Promise<MemberProfileDto> {
    // Garde IDOR (T-04-25) : un userId hors org (ou inexistant) ne doit créer aucune ligne.
    if ((await getMemberRole(orgId, userId)) === null) {
      throw new NotFoundException("Membre introuvable dans l'organisation.");
    }

    const values = {
      weeklyCapacityHours: String(input.weeklyCapacityHours),
      costRate: input.costRate === null ? null : String(input.costRate),
    };
    const row = (await forOrg(orgId).memberProfile.upsert({
      where: { orgId_userId: { orgId, userId } },
      create: { userId, ...values },
      update: values,
    } as never)) as unknown as MemberProfileRow;

    return {
      userId: row.userId,
      weeklyCapacityHours: row.weeklyCapacityHours.toString(),
      costRate: row.costRate === null ? null : row.costRate.toString(),
    };
  }
}
