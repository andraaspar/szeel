// Kept in line with `src/easing.rs` by the cases both test: tests/easing-cases.json.
/**
 * CSS easing functions as szeel reads them from `ease=…` (see `src/easing.rs`):
 * parsing, evaluating and writing them back. Whether a scene's `ease` is valid
 * comes from szeel itself (`EaseSite.error`); this is for drawing and editing.
 */

import { fmt } from './format'

export type StepPosition = 'start' | 'end' | 'none' | 'both'

export type Easing =
  | { kind: 'linear' }
  | { kind: 'bezier'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'steps'; n: number; pos: StepPosition }

export const LINEAR: Easing = { kind: 'linear' }

const bezier = (x1: number, y1: number, x2: number, y2: number): Easing => ({ kind: 'bezier', x1, y1, x2, y2 })

/** The keywords, as written in a scene, with what they stand for. */
export const KEYWORDS: readonly { value: string; label: string; easing: Easing }[] = [
  { value: 'no', label: 'Linear', easing: LINEAR },
  { value: 'yes', label: 'Ease', easing: bezier(0.25, 0.1, 0.25, 1) },
  { value: 'in', label: 'Ease in', easing: bezier(0.42, 0, 1, 1) },
  { value: 'out', label: 'Ease out', easing: bezier(0, 0, 0.58, 1) },
  { value: 'in-out', label: 'Ease in-out', easing: bezier(0.42, 0, 0.58, 1) },
  { value: 'step-start', label: 'Step start', easing: { kind: 'steps', n: 1, pos: 'start' } },
  { value: 'step-end', label: 'Step end', easing: { kind: 'steps', n: 1, pos: 'end' } },
]

/** A button in the Easing view: a keyword, or a starting point for one kind of easing. */
export interface Preset {
  id: string
  label: string
  /** The `ease` value it sets. */
  value: string
  easing: Easing
}

/** The preset for a keyword. */
function keyword(id: string, value: string): Preset {
  const k = KEYWORDS.find((k) => k.value === value)
  if (!k) throw new Error(`no easing keyword \`${value}\``)
  return { id, ...k }
}

/** The Easing view's presets, in the order shown: every keyword, and `steps(4)` to start from. */
export const PRESETS: readonly Preset[] = [
  keyword('linear', 'no'),
  keyword('ease', 'yes'),
  keyword('ease-in', 'in'),
  keyword('ease-out', 'out'),
  keyword('ease-in-out', 'in-out'),
  { id: 'steps', label: 'Steps', value: 'steps(4)', easing: { kind: 'steps', n: 4, pos: 'end' } },
  keyword('step-start', 'step-start'),
  keyword('step-end', 'step-end'),
]

const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/

/** The largest step count the renderer takes (a `u32`). */
const U32_MAX = 2 ** 32 - 1

/** Parses an `ease` value; a message saying what is wrong if it isn't one. */
export function parseEasing(raw: string): Easing | string {
  const s = raw.trim()
  const open = s.indexOf('(')
  if (open < 0) return KEYWORDS.find((k) => k.value === s)?.easing ?? `unknown easing function \`${s}\``
  if (!s.endsWith(')')) return 'missing `)`'
  const name = s.slice(0, open).trim()
  const args = s
    .slice(open + 1, -1)
    .split(',')
    .map((a) => a.trim())
  if (name === 'cubic-bezier') {
    if (args.length !== 4) return `\`cubic-bezier\` takes 4 numbers, not ${args.length}`
    const n = args.map(Number)
    // Decimal numbers only, as Rust's `f32` parser reads them (no `0x…`, no `Infinity`).
    const bad = args.findIndex((a, i) => !DECIMAL.test(a) || !Number.isFinite(n[i]))
    if (bad >= 0) return `\`${args[bad]}\` is not a number`
    const [x1, y1, x2, y2] = n
    if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) return 'the x values of `cubic-bezier` must be from 0 to 1'
    return bezier(x1, y1, x2, y2)
  }
  if (name === 'steps') {
    if (args.length > 2) return '`steps` takes a count and an optional position'
    const n = Number(args[0])
    if (!/^\+?\d+$/.test(args[0]) || n < 1 || n > U32_MAX) return `\`${args[0]}\` is not a positive whole number`
    const positions: Record<string, StepPosition> = {
      'jump-end': 'end',
      end: 'end',
      'jump-start': 'start',
      start: 'start',
      'jump-none': 'none',
      'jump-both': 'both',
    }
    const pos = args.length > 1 ? positions[args[1]] : 'end'
    if (!pos) {
      return `unknown step position \`${args[1]}\`; expected jump-start, jump-end, jump-none, jump-both, start or end`
    }
    if (pos === 'none' && n < 2) return '`steps` with `jump-none` needs at least 2 steps'
    return { kind: 'steps', n, pos }
  }
  return `unknown easing function \`${s}\``
}

/** The easing of an `ease` value as found in a scene: linear if there is none, null if it is invalid. */
export function easingOf(value: string | null): Easing | null {
  if (value === null) return LINEAR
  const e = parseEasing(value)
  return typeof e === 'string' ? null : e
}

function same(a: Easing, b: Easing) {
  if (a.kind !== b.kind) return false
  if (a.kind === 'bezier' && b.kind === 'bezier') {
    return (['x1', 'y1', 'x2', 'y2'] as const).every((k) => fmt(a[k], 3) === fmt(b[k], 3))
  }
  if (a.kind === 'steps' && b.kind === 'steps') return a.n === b.n && a.pos === b.pos
  return true
}

/** Writes an easing as an `ease` value: a keyword where there is one for it. */
export function formatEasing(e: Easing): string {
  const k = KEYWORDS.find((k) => same(k.easing, e))
  if (k) return k.value
  if (e.kind === 'bezier') return `cubic-bezier(${fmt(e.x1, 3)}, ${fmt(e.y1, 3)}, ${fmt(e.x2, 3)}, ${fmt(e.y2, 3)})`
  if (e.kind === 'steps') return e.pos === 'end' ? `steps(${e.n})` : `steps(${e.n}, jump-${e.pos})`
  return 'no'
}

/** The eased value of progress `x` in [0, 1], clamped to [0, 1] as the renderer does. */
export function applyEasing(e: Easing, x: number): number {
  if (e.kind === 'linear') return x
  if (e.kind === 'steps') {
    let step = Math.floor(x * e.n)
    if (e.pos === 'start' || e.pos === 'both') step += 1
    const jumps = e.pos === 'none' ? e.n - 1 : e.pos === 'both' ? e.n + 1 : e.n
    return Math.min(jumps, Math.max(0, step)) / jumps
  }
  return Math.min(1, Math.max(0, cubicBezier(e.x1, e.y1, e.x2, e.y2, x)))
}

function cubicBezier(x1: number, y1: number, x2: number, y2: number, x: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by
  const sampleX = (s: number) => ((ax * s + bx) * s + cx) * s
  // x(s) is monotonic on [0, 1] because x1 and x2 are in [0, 1], so bisection always finds it.
  let [lo, hi] = [0, 1]
  let s = x
  for (let i = 0; i < 50; i++) {
    const v = sampleX(s)
    if (Math.abs(v - x) < 1e-7) break
    if (v < x) lo = s
    else hi = s
    s = (lo + hi) / 2
  }
  return ((ay * s + by) * s + cy) * s
}

/**
 * Points along an easing's graph in [0, 1]², for drawing it: exact corners
 * for steps, `samples` points otherwise.
 */
export function easingPoints(e: Easing, samples = 48): [number, number][] {
  if (e.kind === 'linear') {
    return [
      [0, 0],
      [1, 1],
    ]
  }
  if (e.kind === 'steps') {
    const pts: [number, number][] = [[0, applyEasing(e, 0)]]
    for (let i = 1; i <= e.n; i++) {
      const x = i / e.n
      pts.push([x, applyEasing(e, x - 1e-9)], [x, applyEasing(e, x)])
    }
    return pts
  }
  return Array.from({ length: samples + 1 }, (_, i) => [i / samples, applyEasing(e, i / samples)])
}

/** An SVG path of an easing's graph in a box of `w`×`h` pixels at (x, y), y pointing down. */
export function easingPath(e: Easing, x: number, y: number, w: number, h: number, samples?: number): string {
  return easingPoints(e, samples)
    .map(([px, py], i) => `${i ? 'L' : 'M'}${(x + px * w).toFixed(2)} ${(y + (1 - py) * h).toFixed(2)}`)
    .join('')
}
