/** 1 → "1st", 22 → "22nd", 113 → "113th". Pure. */
export function ordinal(n: number): string {
  const t = Math.abs(n) % 100;
  if (t >= 11 && t <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][Math.abs(n) % 10] ?? 'th'}`;
}
