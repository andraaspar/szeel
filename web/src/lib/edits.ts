import type { EaseSite, GradientInfo, PathInfo, PointInfo, StopColor } from './types'

/** One text replacement, in the coordinates of the text it applies to. */
export interface Change {
  from: number
  to: number
  insert: string
}

/** Formats a coordinate with at most `decimals` decimals and no trailing zeros. */
export function fmt(v: number, decimals = 0): string {
  const s = v.toFixed(decimals)
  const n = Number(s)
  return Object.is(n, -0) ? '0' : String(n)
}

export function movePoint(p: PointInfo, x: number, y: number, decimals = 0): Change[] {
  return [
    { from: p.xr[0], to: p.xr[1], insert: fmt(x, decimals) },
    { from: p.yr[0], to: p.yr[1], insert: fmt(y, decimals) },
  ]
}

/** Turns a `node` into a `cusp`, or a `cusp` back into a smooth `node`. */
export function toggleCusp(p: PointInfo): Change {
  return { from: p.nr[0], to: p.nr[1], insert: p.cusp ? 'node' : 'cusp' }
}

function lineStart(text: string, i: number): number {
  return text.lastIndexOf('\n', i - 1) + 1
}

function lineEnd(text: string, i: number): number {
  const e = text.indexOf('\n', i)
  return e < 0 ? text.length : e
}

/** End of a node's span with trailing whitespace and terminator removed. */
function trimmedEnd(text: string, [from, to]: [number, number]): number {
  let e = to
  while (e > from && /[\s;]/.test(text[e - 1])) e--
  return e
}

/** Inserts a point after point `after` of `path` (or before the first if -1). */
export function insertPoint(text: string, path: PathInfo, after: number, x: number, y: number): Change {
  const node = `node ${fmt(x)} ${fmt(y)}`
  const anchor = path.points[Math.max(after, 0)]
  if (after < 0) {
    const ls = lineStart(text, anchor.node[0])
    const indent = text.slice(ls, anchor.node[0])
    if (/^\s*$/.test(indent)) return { from: ls, to: ls, insert: `${indent}${node}\n` }
    return { from: anchor.node[0], to: anchor.node[0], insert: `${node}; ` }
  }
  const e = trimmedEnd(text, anchor.node)
  const ls = lineStart(text, anchor.node[0])
  const le = lineEnd(text, e)
  const before = text.slice(ls, anchor.node[0])
  const rest = text.slice(e, le)
  if (/^\s*$/.test(before) && /^\s*;?\s*(\/\/.*)?$/.test(rest)) {
    return { from: le, to: le, insert: `\n${before}${node}` }
  }
  return { from: e, to: e, insert: `; ${node}` }
}

/** Removes a `node` or `cusp`, and its line if it stands alone on it. */
export function deletePoint(text: string, p: PointInfo): Change {
  const e = trimmedEnd(text, p.node)
  const ls = lineStart(text, p.node[0])
  const le = lineEnd(text, e)
  if (/^\s*$/.test(text.slice(ls, p.node[0])) && /^\s*;?\s*$/.test(text.slice(e, le))) {
    return { from: ls, to: Math.min(le + 1, text.length), insert: '' }
  }
  const m = /^\s*;\s*/.exec(text.slice(e))
  return { from: p.node[0], to: e + (m ? m[0].length : 0), insert: '' }
}

/**
 * Adds a new path at the end of the file, so it is drawn in front of
 * everything else, centred on (cx, cy).
 */
export function newPath(text: string, cx: number, cy: number, size: number): Change {
  const at = text.length
  const r = Math.max(10, Math.round(size / 4))
  const hue = Math.floor(Math.random() * 360)
  const insert =
    `\npath {\n` +
    `    node ${fmt(cx - r)} ${fmt(cy)}\n` +
    `    node ${fmt(cx)} ${fmt(cy - r / 2)}\n` +
    `    node ${fmt(cx + r)} ${fmt(cy)}\n` +
    `    gradient 1.5 {\n` +
    `        stop 0 0.7 0.17 ${hue}\n` +
    `        stop ${Math.round(r / 5)} 0.7 0.17 ${hue} 0\n` +
    `    }\n` +
    `}\n`
  return { from: at, to: at, insert: text && !text.endsWith('\n') ? '\n' + insert : insert }
}

/** Index of the innermost path whose node contains `pos`, or -1. */
export function pathAt(paths: PathInfo[], pos: number): number {
  let best = -1
  for (let i = 0; i < paths.length; i++) {
    const [a, b] = paths[i].node
    if (pos >= a && pos <= b && (best < 0 || b - a < paths[best].node[1] - paths[best].node[0])) best = i
  }
  return best
}

/**
 * For each Bézier segment of a path, the index of the point it starts from.
 * Segments are built from distinct points only, so repeated points are skipped.
 */
export function segmentStarts(path: PathInfo): number[] {
  const starts: number[] = []
  let prev: PointInfo | null = null
  path.points.forEach((p, i) => {
    if (!prev || prev.x !== p.x || prev.y !== p.y) starts.push(i)
    prev = p
  })
  return starts
}

/** Characters a reformat may add, drop or change. */
const LAYOUT = /[\s;]/

/**
 * The changes that turn `from` into `to` when they differ only in layout
 * (whitespace and `;`), so the cursor and undo history stay where they
 * belong. Null if they differ in anything else.
 */
export function layoutChanges(from: string, to: string): Change[] | null {
  const changes: Change[] = []
  let i = 0
  let j = 0
  for (;;) {
    let i2 = i
    let j2 = j
    while (i2 < from.length && LAYOUT.test(from[i2])) i2++
    while (j2 < to.length && LAYOUT.test(to[j2])) j2++
    if (from.slice(i, i2) !== to.slice(j, j2)) changes.push({ from: i, to: i2, insert: to.slice(j, j2) })
    if (i2 === from.length || j2 === to.length) return i2 === from.length && j2 === to.length ? changes : null
    if (from[i2] !== to[j2]) return null
    i = i2 + 1
    j = j2 + 1
  }
}

/** Names stop `s` of gradient `g` of a path, for sets of selected stops. */
export function stopKey(g: number, s: number): string {
  return `${g}:${s}`
}

/**
 * Moves gradient `g` of `path` to `t`, kept where the path has gradients
 * (on a `loop`, on the side it is on) and written with `decimals` decimals.
 */
export function moveGradient(path: PathInfo, g: GradientInfo, t: number, decimals: number): Change {
  const ulp = 10 ** -decimals
  let [lo, hi] = [0, 4 - ulp]
  if (path.closed) [lo, hi] = g.t < 2.5 ? [1, 2 - ulp] : [3, 4 - ulp]
  return { from: g.tr[0], to: g.tr[1], insert: fmt(Math.min(hi, Math.max(lo, t)), decimals) }
}

/** Names node `j` of path `path`, for sets of selected nodes. */
export function nodeKey(path: number, j: number): string {
  return `${path}:${j}`
}

export function parseKey(key: string): [number, number] {
  const [p, j] = key.split(':')
  return [Number(p), Number(j)]
}

/** The number of decimals a coordinate is written with. */
export function decimalsIn(text: string, [from, to]: [number, number]): number {
  const m = /\.(\d+)/.exec(text.slice(from, to))
  return m ? m[1].length : 0
}

/**
 * Sets the distances of some stops of a gradient: `moves` maps a stop index
 * to the distance wanted. Each is kept at 0 or more, and between the stops on
 * either side (as they end up), so distances never decrease.
 */
export function moveStops(g: GradientInfo, moves: Map<number, number>, decimals: (si: number) => number): Change[] {
  const d = g.colors.map((c, si) => moves.get(si) ?? c.d)
  const moved = (si: number) => moves.has(si) && d[si] !== null && g.colors[si].args[0]
  const near = (si: number, step: number) => {
    for (let j = si + step; j >= 0 && j < d.length; j += step) if (d[j] !== null) return d[j]!
    return null
  }
  // Up the list, no stop below the one before it; then down, none above the one after.
  for (let si = 0; si < d.length; si++) {
    if (moved(si)) d[si] = Math.max(0, d[si]!, near(si, -1) ?? 0)
  }
  for (let si = d.length - 1; si >= 0; si--) {
    const next = moved(si) ? near(si, 1) : null
    if (next !== null) d[si] = Math.min(d[si]!, next)
  }
  const changes: Change[] = []
  for (let si = 0; si < d.length; si++) {
    if (!moved(si)) continue
    const r = g.colors[si].args[0]
    changes.push({ from: r[0], to: r[1], insert: fmt(d[si]!, decimals(si)) })
  }
  return changes
}

/** Decimals colour values are written with: L, C, H, alpha. */
const COLOR_DECIMALS = [3, 3, 1, 2]

/**
 * Sets a stop's OKLCH colour (`lch`) and/or alpha (`a`), leaving out what is
 * not given. Adds an alpha value if the stop has none and `a` isn't 1.
 * Nothing changes for a stop that doesn't give its colour as numbers.
 */
export function setStopColor(c: StopColor, lch: [number, number, number] | null, a: number | null): Change[] {
  if (!c.lcha || c.args.length < 4) return []
  const changes: Change[] = []
  if (lch) {
    lch.forEach((v, i) => {
      const r = c.args[i + 1]
      changes.push({ from: r[0], to: r[1], insert: fmt(v, COLOR_DECIMALS[i]) })
    })
  }
  if (a !== null) {
    const v = fmt(Math.min(1, Math.max(0, a)), COLOR_DECIMALS[3])
    const r = c.args[4]
    if (r) changes.push({ from: r[0], to: r[1], insert: v })
    else if (v !== '1' && changes.length) changes[changes.length - 1].insert += ` ${v}`
    else if (v !== '1') changes.push({ from: c.args[3][1], to: c.args[3][1], insert: ` ${v}` })
  }
  return changes
}

/** Words KDL reads as something other than a string when written bare. */
const KDL_RESERVED = new Set(['true', 'false', 'null', 'inf', 'nan'])

/** An `ease` value as KDL: bare where that reads back as the same string, quoted otherwise. */
function kdlString(v: string): string {
  return /^[a-z][a-z-]*$/.test(v) && !KDL_RESERVED.has(v) ? v : JSON.stringify(v)
}

/**
 * Sets the easing of a `gradient` or `stop` to `value`, or removes it for
 * `no` (linear, the default) or null. Null if nothing changes.
 */
export function setEase(text: string, site: EaseSite, value: string | null): Change | null {
  if (value === null || value === 'no') {
    if (!site.er) return null
    let from = site.er[0]
    while (from > 0 && /[ \t]/.test(text[from - 1])) from--
    return { from, to: site.er[1], insert: '' }
  }
  const entry = `ease=${kdlString(value)}`
  if (site.er) return text.slice(site.er[0], site.er[1]) === entry ? null : { from: site.er[0], to: site.er[1], insert: entry }
  return { from: site.ea, to: site.ea, insert: ` ${entry}` }
}

/** Names the easing of gradient `g` of a path into the next gradient, for sets of selected easings. */
export function gradientEaseKey(g: number): string {
  return `g:${g}`
}

/** Names the easing from stop `s` of gradient `g` into the next stop. */
export function stopEaseKey(g: number, s: number): string {
  return `s:${g}:${s}`
}

/** Reads back an easing key: the gradient, and the stop (null for the gradient's own easing). */
export function parseEaseKey(key: string): [number, number | null] {
  const [kind, g, s] = key.split(':')
  return [Number(g), kind === 's' ? Number(s) : null]
}

/** A gradient's easing into the next gradient along `t`, in the loop of `t` they share. */
export interface GradientLink {
  /** The gradient easing, and the next one, by index. */
  g: number
  next: number
  /** From the gradient's `t` to the next one's, which is past the end of the loop where it wraps round. */
  from: number
  to: number
  /** Where the loop starts, and its length. */
  lo: number
  period: number
}

/**
 * Which gradient each gradient of a path eases into, as the renderer has it:
 * gradients ease into the next along `t`, the last of a loop (the whole
 * of an open path, or one side of a closed one) round to the first. A
 * gradient alone in its loop has nothing to ease into.
 */
export function gradientLinks(path: PathInfo): GradientLink[] {
  const loops = path.closed
    ? [
        [1, 1],
        [3, 1],
      ]
    : [[0, 4]]
  return loops.flatMap(([lo, period]) => {
    const gs = path.gradients
      .map((g, i) => ({ t: g.t, i }))
      .filter(({ t }) => t >= lo && t < lo + period)
      .sort((a, b) => a.t - b.t)
    if (gs.length < 2) return []
    return gs.map((a, j) => {
      const b = gs[(j + 1) % gs.length]
      return { g: a.i, next: b.i, from: a.t, to: j + 1 < gs.length ? b.t : b.t + period, lo, period }
    })
  })
}
