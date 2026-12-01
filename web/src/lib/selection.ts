/**
 * What is selected, and the rules that keep it whole:
 *
 * 1. Selected nodes belong to selected paths.
 * 2. Selected stops and easings belong to the gradient path (the first
 *    selected path), and are cleared when it changes.
 * 3. After each analysis, anything the scene no longer has is dropped.
 *
 * Each function returns the selection it was given when nothing changed, so
 * state holding it isn't updated for nothing. The sets are never changed in place.
 */
import { gradientLinks, pathAt } from './edits'
import { gradientEaseKey, nodeKey, parseEaseKey, parseNodeKey, parseStopKey, stopEaseKey, stopKey } from './keys'
import type { EaseKey, NodeKey, StopKey } from './keys'
import type { Analysis, Range } from './types'

export interface Sel {
  /** Paths, by index in `Analysis.paths`. */
  paths: Set<number>
  /** Nodes of the selected paths. */
  nodes: Set<NodeKey>
  /** Stops of the gradient path. */
  stops: Set<StopKey>
  /** Easings of the gradient path, between gradients and between stops. */
  eases: Set<EaseKey>
}

export const EMPTY_SEL: Sel = Object.freeze<Sel>({ paths: new Set(), nodes: new Set(), stops: new Set(), eases: new Set() })

/** `b`, or `a` if it holds the same. */
function same<T>(a: Set<T>, b: Set<T>): Set<T> {
  return a.size === b.size && [...a].every((x) => b.has(x)) ? a : b
}

/** `sel` changed to `next`, keeping each set of `sel` that holds the same; `sel` itself if all do. */
function changed(sel: Sel, next: Partial<Sel>): Sel {
  const out: Sel = {
    paths: same(sel.paths, next.paths ?? sel.paths),
    nodes: same(sel.nodes, next.nodes ?? sel.nodes),
    stops: same(sel.stops, next.stops ?? sel.stops),
    eases: same(sel.eases, next.eases ?? sel.eases),
  }
  return out.paths === sel.paths && out.nodes === sel.nodes && out.stops === sel.stops && out.eases === sel.eases ? sel : out
}

/** The elements of `set` that pass `keep`; `set` itself if all do. */
function filtered<T>(set: Set<T>, keep: (x: T) => boolean): Set<T> {
  const kept = [...set].filter(keep)
  return kept.length === set.size ? set : new Set(kept)
}

/** The path the gradient panel shows: the first selected one the scene has, or -1. */
export function gradientPathOf(sel: Sel, a: Analysis): number {
  let first = -1
  for (const i of sel.paths) if (i < a.paths.length && (first < 0 || i < first)) first = i
  return first
}

/** Selects `paths`, keeping only nodes of those paths, and stops and easings only if the gradient path stays. */
export function withPaths(sel: Sel, paths: Set<number>, a: Analysis): Sel {
  const nodes = filtered(sel.nodes, (k) => paths.has(parseNodeKey(k)[0]))
  if (gradientPathOf({ ...sel, paths }, a) === gradientPathOf(sel, a)) return changed(sel, { paths, nodes })
  return changed(sel, { paths, nodes, stops: EMPTY_SEL.stops, eases: EMPTY_SEL.eases })
}

export function withNodes(sel: Sel, nodes: Set<NodeKey>): Sel {
  return changed(sel, { nodes })
}

export function withStops(sel: Sel, stops: Set<StopKey>, eases: Set<EaseKey>): Sel {
  return changed(sel, { stops, eases })
}

/** Deselects the nodes if there are any, else the paths (and with them the stops and easings). */
export function escape(sel: Sel, a: Analysis): Sel {
  if (sel.nodes.size) return withNodes(sel, EMPTY_SEL.nodes)
  return withPaths(sel, EMPTY_SEL.paths, a)
}

/**
 * The selection for a cursor at `pos` in the code: the innermost path it is
 * in, and the node, stops and easings it is in. Null if it isn't in a path.
 * Gives back `sel` if that is what it already is.
 */
export function atCursor(sel: Sel, a: Analysis, pos: number): Sel | null {
  const pi = pathAt(a.paths, pos)
  if (pi < 0) return null
  const inside = (r: Range | null) => !!r && pos >= r[0] && pos <= r[1]
  const path = a.paths[pi]
  const j = path.points.findIndex((p) => inside(p.node))
  const stops: StopKey[] = []
  const eases: EaseKey[] = []
  path.gradients.forEach((g, gi) => {
    if (inside(g.er)) eases.push(gradientEaseKey(gi))
    g.colors.forEach((c, si) => {
      if (inside(c.node)) stops.push(stopKey(gi, si))
      if (inside(c.er) && si + 1 < g.colors.length) eases.push(stopEaseKey(gi, si))
    })
  })
  return changed(sel, {
    paths: new Set([pi]),
    nodes: new Set(j >= 0 ? [nodeKey(pi, j)] : []),
    stops: new Set(stops),
    eases: new Set(eases),
  })
}

/** Drops what the scene in `a` no longer has: paths, nodes, stops, and easings (a gradient's needs a next gradient). */
export function prune(sel: Sel, a: Analysis): Sel {
  const paths = filtered(sel.paths, (i) => i < a.paths.length)
  const nodes = filtered(sel.nodes, (k) => {
    const [i, j] = parseNodeKey(k)
    return paths.has(i) && j < a.paths[i].points.length
  })
  const path = a.paths[gradientPathOf({ ...sel, paths }, a)]
  const gs = path?.gradients ?? []
  const stopCount = (g: number) => gs[g]?.colors.length ?? 0
  const stops = filtered(sel.stops, (k) => {
    const [g, st] = parseStopKey(k)
    return st < stopCount(g)
  })
  const links = path ? gradientLinks(path) : []
  const eases = filtered(sel.eases, (k) => {
    const [g, st] = parseEaseKey(k)
    return st === null ? links.some((l) => l.g === g) : st + 1 < stopCount(g)
  })
  return changed(sel, { paths, nodes, stops, eases })
}
