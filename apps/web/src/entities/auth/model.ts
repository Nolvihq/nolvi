export function authErrorMessage(_error: unknown): string {
  return "";
}

export function canSubmitSignup(_state: {
  acceptTerms: boolean;
  firstAccount: boolean;
  installCode: string;
}): boolean {
  return true;
}
