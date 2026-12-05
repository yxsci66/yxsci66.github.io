export const maxPassphraseInputLength = 512;

export function isValidPassphrase(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > maxPassphraseInputLength
    || value !== value.trim() || /[\p{Cc}\p{Cs}]/u.test(value)) return false;
  const characters = [...value].length;
  return characters >= 8 && characters <= 256;
}
