/**
 * How wide a strip reading is, in em of its own font, so CSS can shrink the
 * number just enough to fit its slot (ride.css, `.og-ride-metrics__value`).
 *
 * The strip has no fixed width: End and Menu sit on either side, a 320 px phone
 * or the landscape column leaves each slot under 60 px, and "10:42 PM" or
 * "105 mph" at full size would spill out of it. The estimates are a little wide
 * on purpose (the widest digit, bold letters), so the reading always fits; CSS
 * never grows a reading past its normal size.
 */

export interface ReadingFit {
  /** The value's width in em of the value font (Outfit 700). */
  readonly valueEm: number;
  /** The unit's width in em of the unit font, 0 when there is no unit. */
  readonly unitEm: number;
}

function valueCharEm(char: string): number {
  if (char >= "0" && char <= "9") return 0.64;
  if (char === ":" || char === "." || char === ",") return 0.32;
  if (char === " ") return 0.25;
  if (char === "-") return 0.5;
  return 1;
}

function unitCharEm(char: string): number {
  if (char === "%") return 1;
  if ("mwMW".includes(char)) return 0.9;
  if (char === "/") return 0.4;
  if (char === "°") return 0.45;
  if (char >= "A" && char <= "Z") return 0.85;
  return 0.65;
}

function sum(text: string, width: (char: string) => number): number {
  let total = 0;
  for (const char of text) total += width(char);
  return Math.round(total * 100) / 100;
}

export function readingFit(value: string, unit: string | null): ReadingFit {
  return {
    valueEm: Math.max(0.64, sum(value, valueCharEm)),
    unitEm: unit === null ? 0 : sum(unit, unitCharEm),
  };
}
