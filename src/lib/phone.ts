// Phone numbers are collected at sign-up for contact only — never verified,
// never used to sign in. Myanmar mobile numbers are normalised to +95 form.
export function normalizePhone(raw: string): string | null {
  const cleaned = raw.replace(/[\s()-]/g, "");
  if (/^09\d{7,9}$/.test(cleaned)) return "+95" + cleaned.slice(1);
  if (/^\+959\d{7,9}$/.test(cleaned)) return cleaned;
  if (/^959\d{7,9}$/.test(cleaned)) return "+" + cleaned;
  if (/^\+\d{8,15}$/.test(cleaned)) return cleaned;
  return null;
}
