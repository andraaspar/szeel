/**
 * OKLCH colour maths for the colour picker: conversion to sRGB, the sRGB
 * gamut, and the most colourful sRGB colour of each hue (its cusp).
 */

export type Lch = [number, number, number]
/** OKLCH and alpha. */
export type Lcha = [number, number, number, number]

/** OKLCH to linear sRGB, unclipped. */
export function linearSrgb(l: number, c: number, h: number): [number, number, number] {
  const r = (h * Math.PI) / 180
  const out: [number, number, number] = [0, 0, 0]
  oklabToLinearSrgb(l, c * Math.cos(r), c * Math.sin(r), out)
  return out
}

/** OKLab to linear sRGB, unclipped, written into `out` (so painting pixels allocates nothing). */
function oklabToLinearSrgb(l: number, a: number, b: number, out: [number, number, number]) {
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b
  const s_ = l - 0.0894841775 * a - 1.291485548 * b
  const L = l_ * l_ * l_
  const M = m_ * m_ * m_
  const S = s_ * s_ * s_
  out[0] = 4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S
  out[1] = -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S
  out[2] = -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S
}

const EPS = 1e-4

export function inGamut(l: number, c: number, h: number): boolean {
  return linearSrgb(l, c, h).every((v) => v >= -EPS && v <= 1 + EPS)
}

/** Gamma-encodes a linear sRGB channel and scales it to 0–255, clipping. */
function encode(v: number): number {
  const x = Math.min(1, Math.max(0, v))
  return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055))
}

/** How finely encodeFast samples the gamma curve: enough to give what encode does, give or take 1. */
const ENCODE_STEPS = 1 << 14
const encodeTable = Uint8Array.from({ length: ENCODE_STEPS + 1 }, (_, i) => encode(i / ENCODE_STEPS))

/** encode() from a table, for painting many pixels. (`+ 0.5 | 0` rounds; Math.round took twice as long in the colour picker.) */
function encodeFast(v: number): number {
  return encodeTable[v <= 0 ? 0 : v >= 1 ? ENCODE_STEPS : (v * ENCODE_STEPS + 0.5) | 0]
}

/**
 * Writes OKLCH colours of hue `h` as 8-bit sRGB into `out` at `i`, clipping:
 * rgb8 with the hue's trigonometry done once and the gamma curve from a
 * table, for painting many pixels of one hue.
 */
export function rgb8AtHue(h: number): (l: number, c: number, out: Uint8ClampedArray, i: number) => void {
  const r = (h * Math.PI) / 180
  const [cos, sin] = [Math.cos(r), Math.sin(r)]
  const rgb: [number, number, number] = [0, 0, 0]
  return (l, c, out, i) => {
    oklabToLinearSrgb(l, c * cos, c * sin, rgb)
    out[i] = encodeFast(rgb[0])
    out[i + 1] = encodeFast(rgb[1])
    out[i + 2] = encodeFast(rgb[2])
  }
}

/** OKLCH as 8-bit sRGB, clipping colours outside the gamut. */
export function rgb8(l: number, c: number, h: number): [number, number, number] {
  const [r, g, b] = linearSrgb(l, c, h)
  return [encode(r), encode(g), encode(b)]
}

/** The largest chroma at lightness `l` and hue `h` that sRGB can show. */
export function maxChroma(l: number, h: number): number {
  if (l <= 0 || l >= 1) return 0
  let lo = 0
  let hi = 0.4
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2
    if (inGamut(l, mid, h)) lo = mid
    else hi = mid
  }
  return lo
}

/** The most colourful sRGB colour of hue `h`: its lightness and chroma. */
export function cusp(h: number): { l: number; c: number } {
  // Chroma rises with lightness up to the cusp and falls after it: sample, then narrow down.
  let best = 0.5
  let bestC = -1
  for (let l = 0.05; l < 1; l += 0.05) {
    const c = maxChroma(l, h)
    if (c > bestC) [best, bestC] = [l, c]
  }
  let [lo, hi] = [best - 0.05, best + 0.05]
  for (let i = 0; i < 18; i++) {
    const a = lo + (hi - lo) / 3
    const b = hi - (hi - lo) / 3
    if (maxChroma(a, h) < maxChroma(b, h)) lo = a
    else hi = b
  }
  const l = (lo + hi) / 2
  return { l, c: maxChroma(l, h) }
}

let cuspTable: [number, number, number][] | null = null

/** The cusp colour of each degree of hue, as 8-bit sRGB, for drawing the hue ring. */
export function cuspColors(): [number, number, number][] {
  if (!cuspTable) {
    cuspTable = []
    for (let h = 0; h < 360; h++) {
      const { l, c } = cusp(h)
      cuspTable.push(rgb8(l, c, h))
    }
  }
  return cuspTable
}

export function css(l: number, c: number, h: number, a = 1): string {
  return `oklch(${l} ${c} ${h} / ${a})`
}

/**
 * Blends two OKLCH colours with alpha as the renderer does: shorter-arc hue,
 * a missing hue taken from the other colour, L and C premultiplied by alpha.
 */
export function lerpOklch(
  [l0, c0, h0, a0]: Lcha,
  [l1, c1, h1, a1]: Lcha,
  f: number,
): Lcha {
  const a = a0 + (a1 - a0) * f
  if (a <= 0) return [0, 0, 0, 0]
  const l = (l0 * a0 + (l1 * a1 - l0 * a0) * f) / a
  const c = (c0 * a0 + (c1 * a1 - c0 * a0) * f) / a
  let [ha, hb] = [h0, h1]
  if (c0 <= 1e-5) ha = hb
  else if (c1 <= 1e-5) hb = ha
  let dh = hb - ha
  if (dh > 180) dh -= 360
  else if (dh < -180) dh += 360
  const h = (((ha + dh * f) % 360) + 360) % 360
  return [l, c, h, a]
}
