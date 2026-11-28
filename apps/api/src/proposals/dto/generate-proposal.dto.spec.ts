import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { GenerateProposalDto } from "./generate-proposal.dto";

// 07.1 WR-03 : la génération IA ne lit aucun modèle de proposition ; le DTO n'accepte plus `templateId`.
// Même options que le ValidationPipe global (whitelist) : un champ non déclaré est retiré, pas validé.
const DEAL_ID = "11111111-1111-4111-8111-111111111111";

describe("GenerateProposalDto (WR-03)", () => {
  it("retire templateId au lieu de le valider ou de le transmettre", async () => {
    const dto = plainToInstance(GenerateProposalDto, { dealId: DEAL_ID, brief: "Brief", templateId: "pas-un-uuid" });

    const errors = await validate(dto, { whitelist: true });

    expect(errors).toHaveLength(0);
    expect(dto).not.toHaveProperty("templateId");
  });

  it("garde dealId et brief", async () => {
    const dto = plainToInstance(GenerateProposalDto, { dealId: DEAL_ID, brief: "Brief" });

    const errors = await validate(dto, { whitelist: true });

    expect(errors).toHaveLength(0);
    expect(dto).toMatchObject({ dealId: DEAL_ID, brief: "Brief" });
  });
});
