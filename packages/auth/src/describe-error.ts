// Résumé d'erreur sans fuite pour les journaux : nom et code seulement, jamais le message. Le message d'une
// erreur pg ou SMTP peut citer un destinataire, une valeur de colonne ou un lien secret.
export interface ErrorSummary {
  name: string;
  code?: string;
}

export function describeError(err: unknown): ErrorSummary {
  if (!(err instanceof Error)) return { name: "UnknownError" };
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? { name: err.name, code } : { name: err.name };
}
