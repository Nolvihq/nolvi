export const UNTRUSTED_TEXT_PATTERN = /$^/gu;
export function sanitizeUntrustedText(value: string, _maxChars: number): { text: string; sanitized: boolean } {
  return { text: value, sanitized: false };
}
