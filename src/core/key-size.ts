// RSA key sizes a new identity can have (Advanced in the identity wizard)
export const KEY_SIZES = [2048, 3072, 4096] as const;
export const DEFAULT_KEY_SIZE = 4096;

export function checkKeySize(raw: unknown): number {
  if (!(KEY_SIZES as readonly unknown[]).includes(raw)) throw new Error('Invalid key size');
  return raw as number;
}
