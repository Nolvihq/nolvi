import { plainToInstance } from "class-transformer";
import { validate, type ValidationError } from "class-validator";
import { McpToolError } from "./run-tool";

// Refus de validation d'un outil (T-05-53) : le message ne liste que les chemins de champs, jamais les valeurs
// envoyées par l'assistant.
export class McpValidationError extends McpToolError {
  constructor(readonly fields: string[]) {
    super("errors.invalid_params", "VALIDATION_ERROR", { fields: fields.join(", ") });
  }
}

function collectFields(errors: ValidationError[], prefix: string): string[] {
  return errors.flatMap((error) => {
    const path = prefix === "" ? error.property : `${prefix}.${error.property}`;
    const nested = error.children ?? [];
    return nested.length > 0 ? collectFields(nested, path) : [path];
  });
}

// Mêmes DTO class-validator que les contrôleurs web : aucune règle recopiée dans les outils. Les clés hors DTO sont
// retirées (whitelist), ce qui écarte statut, orgId et tout autre champ géré par le serveur.
export async function validateDto<T extends object>(cls: new () => T, input: unknown, pathPrefix = ""): Promise<T> {
  // Les clés absentes (undefined) sont retirées : le service reçoit un patch sans clé vide, comme depuis le web.
  const source =
    typeof input === "object" && input !== null
      ? Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined))
      : {};
  const instance = plainToInstance(cls, source);
  const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: false });
  if (errors.length > 0) throw new McpValidationError(collectFields(errors, pathPrefix));
  return instance;
}
