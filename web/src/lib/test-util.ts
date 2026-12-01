/**
 * Helpers for tests: applying changes to text, and building the analysis
 * types from a scene's text the way `analyze.rs` does, so fixtures can be
 * written as KDL rather than as hand-counted offsets.
 */
import type { Change } from './edits'
import { parseEasing } from './easing'
import type { GradientInfo, PathInfo, PointInfo, Range, StopColor } from './types'

/** Applies `changes` (in the coordinates of `text`) from back to front. Nulls are skipped. */
export function applyChanges(text: string, changes: Change | null | (Change | null)[]): string {
  const list = (Array.isArray(changes) ? changes : [changes]).filter((c): c is Change => c !== null)
  return [...list]
    .sort((a, b) => b.from - a.from)
    .reduce((t, c) => t.slice(0, c.from) + c.insert + t.slice(c.to), text)
}

/** The range of the `nth` occurrence of `needle` in `text`. */
export function at(text: string, needle: string, nth = 0): Range {
  let i = -1
  for (let k = 0; k <= nth; k++) {
    i = text.indexOf(needle, i + 1)
    if (i < 0) throw new Error(`occurrence ${nth} of ${JSON.stringify(needle)} not found`)
  }
  return [i, i + needle.length]
}

/** Skips a quoted string starting at `i`; returns the index after it. */
function skipString(text: string, i: number): number {
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') j++
    else if (text[j] === '"') return j + 1
  }
  return text.length
}

/** The index after the `}` matching the `{` at `open`. */
function matchBrace(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') i = skipString(text, i) - 1
    else if (text.startsWith('//', i)) i = lineEndAt(text, i) - 1
    else if (ch === '{') depth++
    else if (ch === '}' && --depth === 0) return i + 1
  }
  throw new Error(`unbalanced { at ${open}`)
}

function lineEndAt(text: string, i: number): number {
  const e = text.indexOf('\n', i)
  return e < 0 ? text.length : e
}

/** A node's name and entries (the ranges of its tokens), and its children's block if it has one. */
interface Head {
  name: Range
  entries: Range[]
  /** The `{`…`}` block, braces included. */
  block: Range | null
  /** The whole node, as `analyze.rs` gives it. */
  node: Range
}

function head(text: string, from: number): Head {
  const tokens: Range[] = []
  let i = from
  let block: Range | null = null
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\n' || ch === ';' || ch === '}' || text.startsWith('//', i)) break
    if (ch === '{') {
      block = [i, matchBrace(text, i)]
      break
    }
    if (/\s/.test(ch)) {
      i++
      continue
    }
    const start = i
    while (i < text.length && !/[\s;{}]/.test(text[i]) && !text.startsWith('//', i)) {
      i = text[i] === '"' ? skipString(text, i) : i + 1
    }
    tokens.push([start, i])
  }
  const [name, ...entries] = tokens
  return { name, entries, block, node: [from, block ? block[1] : tokens[tokens.length - 1][1]] }
}

/** Where each node directly inside `[from, to)` starts. */
function nodeStarts(text: string, from: number, to: number): number[] {
  const out: number[] = []
  let i = from
  while (i < to) {
    if (/[\s;]/.test(text[i])) i++
    else if (text.startsWith('//', i)) i = lineEndAt(text, i)
    else if (text[i] === '}') break
    else {
      out.push(i)
      const h = head(text, i)
      i = h.block ? h.block[1] : h.node[1]
    }
  }
  return out
}

const slice = (text: string, [a, b]: Range) => text.slice(a, b)

/** A KDL number, or null for anything else. */
function num(text: string, r: Range | undefined): number | null {
  if (!r) return null
  const s = slice(text, r)
  return /^[+-]?\d/.test(s) && Number.isFinite(Number(s)) ? Number(s) : null
}

const positional = (text: string, h: Head) => h.entries.filter((r) => !slice(text, r).includes('='))

/** The `ease=…` site of a node. */
function easeSite(text: string, h: Head) {
  const er = h.entries.find((r) => slice(text, r).startsWith('ease=')) ?? null
  let ease: string | null = null
  if (er) {
    const v = slice(text, er).slice('ease='.length)
    if (v.startsWith('"')) ease = JSON.parse(v)
    else if (/^[a-z][a-z-]*$/i.test(v)) ease = v
  }
  const parsed = ease === null ? null : parseEasing(ease)
  const error = er === null ? null
    : ease === null ? '`ease` must be a string'
    : typeof parsed === 'string' ? `bad \`ease\`: ${parsed}` : null
  const last = h.entries[h.entries.length - 1] ?? h.name
  return { ease, er, error, ea: last[1] }
}

export function pointFrom(text: string, from: number): PointInfo {
  const h = head(text, from)
  const [xr, yr] = positional(text, h)
  return {
    x: num(text, xr)!,
    y: num(text, yr)!,
    node: h.node,
    xr,
    yr,
    cusp: slice(text, h.name) === 'cusp',
    nr: h.name,
  }
}

export function stopFrom(text: string, from: number): StopColor {
  const h = head(text, from)
  const args = positional(text, h)
  const [d, l, c, hue] = [0, 1, 2, 3].map((i) => num(text, args[i]))
  const alpha = args.length > 4 ? num(text, args[4]) : 1
  const lcha: StopColor['lcha'] =
    l !== null && c !== null && hue !== null && alpha !== null ? [l, c, hue, alpha] : null
  return { node: h.node, d, lcha, args, ...easeSite(text, h) }
}

export function gradientFrom(text: string, from: number): GradientInfo {
  const h = head(text, from)
  const tr = positional(text, h)[0]
  const colors = h.block
    ? nodeStarts(text, h.block[0] + 1, h.block[1] - 1)
        .filter((i) => slice(text, head(text, i).name) === 'stop')
        .map((i) => stopFrom(text, i))
    : []
  return {
    t: num(text, tr)!,
    node: h.node,
    tr,
    origin: null,
    dir: null,
    colors,
    ...easeSite(text, h),
  }
}

export function pathFrom(text: string, from: number): PathInfo {
  const h = head(text, from)
  const kids = h.block ? nodeStarts(text, h.block[0] + 1, h.block[1] - 1) : []
  const kind = (i: number) => slice(text, head(text, i).name)
  const id = h.entries.map((r) => slice(text, r)).find((s) => s.startsWith('id='))
  return {
    node: h.node,
    name: h.name,
    id: id ? JSON.parse(id.slice(3)) : null,
    closed: slice(text, h.name) === 'loop',
    role: 'draw',
    points: kids.filter((i) => kind(i) === 'node' || kind(i) === 'cusp').map((i) => pointFrom(text, i)),
    curves: [],
    gradients: kids.filter((i) => kind(i) === 'gradient').map((i) => gradientFrom(text, i)),
  }
}

/** Every `path` and `loop` in a scene, at any depth, in file order. */
export function paths(text: string): PathInfo[] {
  const out: PathInfo[] = []
  const walk = (from: number, to: number) => {
    for (const i of nodeStarts(text, from, to)) {
      const h = head(text, i)
      const name = slice(text, h.name)
      if (name === 'path' || name === 'loop') out.push(pathFrom(text, i))
      if (h.block) walk(h.block[0] + 1, h.block[1] - 1)
    }
  }
  walk(0, text.length)
  return out
}

/** The `node` or `cusp` at the `nth` occurrence of `needle`, e.g. `point(text, 'node 10 20')`. */
export function point(text: string, needle: string, nth = 0): PointInfo {
  return pointFrom(text, at(text, needle, nth)[0])
}

/** The `stop` at the `nth` occurrence of `needle`, e.g. `stop(text, 'stop 5 0.7 0.1 30')`. */
export function stop(text: string, needle: string, nth = 0): StopColor {
  return stopFrom(text, at(text, needle, nth)[0])
}

/** The `gradient` at the `nth` occurrence of `needle`, with its stops. */
export function gradient(text: string, needle: string, nth = 0): GradientInfo {
  return gradientFrom(text, at(text, needle, nth)[0])
}
