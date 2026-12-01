/**
 * Names for selected nodes, stops and easings, kept in sets. Each kind is a
 * distinct type, so a set of one kind can't be given keys of another.
 */

declare const brand: unique symbol
type Key<B extends string> = string & { readonly [brand]: B }

/** Point `point` of path `path`: "path:point". */
export type NodeKey = Key<'node'>
/** Stop `stop` of gradient `gradient` of a path: "gradient:stop". */
export type StopKey = Key<'stop'>
/** A gradient's easing into the next gradient, "g:gradient", or a stop's into the next stop, "s:gradient:stop". */
export type EaseKey = Key<'ease'>

/** Names node `j` of path `path`, for sets of selected nodes. */
export const nodeKey = (path: number, j: number) => `${path}:${j}` as NodeKey

/** Names stop `s` of gradient `g` of a path, for sets of selected stops. */
export const stopKey = (g: number, s: number) => `${g}:${s}` as StopKey

/** Names the easing of gradient `g` of a path into the next gradient, for sets of selected easings. */
export const gradientEaseKey = (g: number) => `g:${g}` as EaseKey

/** Names the easing from stop `s` of gradient `g` into the next stop. */
export const stopEaseKey = (g: number, s: number) => `s:${g}:${s}` as EaseKey

function pair(key: string): [number, number] {
  const [a, b] = key.split(':')
  return [Number(a), Number(b)]
}

/** Reads back a node key: the path, and the point. */
export function parseNodeKey(k: NodeKey): [path: number, point: number] {
  return pair(k)
}

/** Reads back a stop key: the gradient, and the stop. */
export function parseStopKey(k: StopKey): [gradient: number, stop: number] {
  return pair(k)
}

/** Reads back an easing key: the gradient, and the stop (null for the gradient's own easing). */
export function parseEaseKey(k: EaseKey): [gradient: number, stop: number | null] {
  const [kind, g, s] = k.split(':')
  return [Number(g), kind === 's' ? Number(s) : null]
}
