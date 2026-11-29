// Money is integer cents everywhere. These only format and parse.

/** 123456 -> "$1,234.56"; -123456 -> "-$1,234.56" */
export const fmt = (cents: number): string => {
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  return `${cents < 0 ? '-' : ''}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
};
/** Always signed: "+$12.50", "-$3.25" */
export const fmtSigned = (cents: number): string => (cents >= 0 ? `+${fmt(cents)}` : fmt(cents));
/** Whole dollars for chart axes: "$1,933" */
export const fmtWhole = (cents: number): string =>
  `${cents < 0 ? '-' : ''}$${Math.round(Math.abs(cents) / 100).toLocaleString('en-US')}`;
/** "2,500.00" or "$2500" -> 250000. Returns null when it is not an amount. */
export const parseMoney = (text: string): number | null => {
  const clean = text.replace(/[$,\s]/g, '');
  if (!/^-?\d*(\.\d{0,2})?$/.test(clean) || !/\d/.test(clean)) return null;
  const negative = clean.startsWith('-');
  const [whole, frac = ''] = clean.replace('-', '').split('.');
  const cents = Number(whole || '0') * 100 + Number(frac.padEnd(2, '0'));
  return negative ? -cents : cents;
};
/** For form fields: 250000 -> "2500.00" */
export const toInput = (cents: number): string => (cents / 100).toFixed(2);
export const pct = (part: number, whole: number): number => (whole > 0 ? (part / whole) * 100 : 0);
