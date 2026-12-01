import type { Lcha } from './color'

/** A source range as UTF-16 offsets: [from, to). */
export type Range = [number, number]

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info'
  message: string
  label: string | null
  help: string | null
  range: Range
}

export interface PointInfo {
  x: number
  y: number
  /** The whole `node` or `cusp` node. */
  node: Range
  xr: Range
  yr: Range
  /** Whether the curve may turn sharply here (a `cusp`, not a `node`). */
  cusp: boolean
  /** The node name, `node` or `cusp`. */
  nr: Range
}

export type Role = 'draw' | 'mask' | 'defs'

export interface PathInfo {
  node: Range
  name: Range
  id: string | null
  closed: boolean
  role: Role
  points: PointInfo[]
  /** Bézier segments: x0 y0 x1 y1 x2 y2 x3 y3. */
  curves: number[][]
  gradients: GradientInfo[]
}

/** The `ease=…` property of a `gradient` or `stop`. */
export interface EaseSite {
  /** The value, if it is a string; null if there is none or it isn't a string. */
  ease: string | null
  /** The whole `ease=…` entry, if there is one. */
  er: Range | null
  /** Why the value is wrong, as szeel reports it; null if there is no `ease` or it is valid. */
  error: string | null
  /** Where a new `ease=…` goes: the end of the node's last entry. */
  ea: number
}

/** Where a gradient sits on its path, and its easing into the next gradient along `t`. */
export interface GradientInfo extends EaseSite {
  t: number
  /** The whole `gradient` node, and its `t` value. */
  node: Range
  tr: Range
  /** The point it runs out from and its unit direction; null where the path has no side at `t`. */
  origin: [number, number] | null
  dir: [number, number] | null
  /** Every `stop` node, in file order, so indices match `target=n`. */
  colors: StopColor[]
}

/** A `stop`, with its easing into the next stop. */
export interface StopColor extends EaseSite {
  /** The whole `stop` node. */
  node: Range
  /** The distance; null if the stop doesn't give it as a number. */
  d: number | null
  /** OKLCH colour and alpha; null if the stop doesn't give them as numbers. */
  lcha: Lcha | null
  /** The values (distance, L, C, H and alpha, as far as given). */
  args: Range[]
}

export type ElementKind = 'path' | 'loop' | 'group' | 'defs' | 'mask' | 'unmask' | 'use'

/** An element as it stands in the file. */
export interface Element {
  kind: ElementKind
  id: string | null
  /** For a `use`, the id it draws. */
  target: string | null
  /** For a path or loop, its index in `Analysis.paths`. */
  path: number | null
  /** The node name. */
  name: Range
  children: Element[]
}

export interface Analysis {
  ok: boolean
  width: number
  height: number
  diagnostics: Diagnostic[]
  paths: PathInfo[]
  /** Top-level elements, in file order (back first). */
  elements: Element[]
}
