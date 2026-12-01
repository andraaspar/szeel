/** Writing numbers into the scene and showing them. */

/** Formats a number with at most `decimals` decimals and no trailing zeros. */
export function fmt(v: number, decimals = 0): string {
  const s = v.toFixed(decimals)
  const n = Number(s)
  return Object.is(n, -0) ? '0' : String(n)
}

/**
 * Formats a number with at most `digits` significant figures, not decimals:
 * for values of any size, such as distances on an axis that may run to thousands.
 */
export function fmtPrecision(v: number, digits: number): string {
  return String(Number(v.toPrecision(digits)))
}
