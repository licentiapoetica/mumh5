// The optional parts of a new identity's certificate (Advanced in the identity wizard). Without
// any of them the certificate holds only the name.

export interface CertOptions {
  organization?: string;
  unit?: string;
  locality?: string;
  state?: string;
  country?: string;
  email?: string;
  years?: number;
  keyBits?: number;
}

// Longest values X.509 allows (RFC 5280, appendix A)
export const CERT_TEXT_LIMITS = { organization: 64, unit: 64, locality: 128, state: 128, email: 128 } as const;
export const MAX_CERT_YEARS = 50;
export const KEY_SIZES = [2048, 3072, 4096] as const;

/** Trimmed, without what was left empty; throws on anything a certificate cannot hold. */
export function cleanCertOptions(raw: unknown): CertOptions {
  const from = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const bad = () => new Error('Invalid certificate details');
  const out: CertOptions = {};
  for (const [key, max] of Object.entries(CERT_TEXT_LIMITS) as [keyof typeof CERT_TEXT_LIMITS, number][]) {
    const value = String(from[key] ?? '').trim();
    if ([...value].length > max) throw bad();
    if (value) out[key] = value;
  }
  if (out.email && !/^[\x21-\x7e]+$/.test(out.email)) throw bad();
  const country = String(from.country ?? '').trim().toUpperCase();
  if (country) {
    if (!/^[A-Z]{2}$/.test(country)) throw bad();
    out.country = country;
  }
  if (from.years != null && from.years !== '') {
    const years = Number(from.years);
    if (!Number.isInteger(years) || years < 1 || years > MAX_CERT_YEARS) throw bad();
    out.years = years;
  }
  if (from.keyBits != null) {
    const bits = Number(from.keyBits);
    if (!(KEY_SIZES as readonly number[]).includes(bits)) throw bad();
    out.keyBits = bits;
  }
  return out;
}
