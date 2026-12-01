import { describe, expect, it } from 'vitest'
import { gradientEaseKey, nodeKey, stopEaseKey, stopKey } from './keys'
import type { EaseKey, NodeKey, StopKey } from './keys'
import { atCursor, EMPTY_SEL, escape, gradientPathOf, prune, withNodes, withPaths, withStops } from './selection'
import type { Sel } from './selection'
import { at, paths } from './test-util'
import type { Analysis } from './types'

const scene = `path {
    node 0 0
    node 10 0
    gradient 0 ease="ease-in" {
        stop 0 0.5 0.1 30 ease="linear"
        stop 5 0.6 0.1 40
    }
    gradient 2 {
        stop 0 0.5 0.1 30
        stop 8 0.6 0.1 40
    }
}
loop {
    node 0 0
    node 10 10
    node 0 10
}
`

function analysis(text: string): Analysis {
  return { ok: true, width: 100, height: 100, diagnostics: [], paths: paths(text), elements: [] }
}

const a = analysis(scene)

function sel(s: { paths?: number[]; nodes?: NodeKey[]; stops?: StopKey[]; eases?: EaseKey[] }): Sel {
  return { paths: new Set(s.paths), nodes: new Set(s.nodes), stops: new Set(s.stops), eases: new Set(s.eases) }
}

const plain = (s: Sel | null) =>
  s && { paths: [...s.paths], nodes: [...s.nodes], stops: [...s.stops], eases: [...s.eases] }

describe('gradientPathOf', () => {
  it('is the first selected path the scene has', () => {
    expect(gradientPathOf(sel({ paths: [1, 0] }), a)).toBe(0)
    expect(gradientPathOf(sel({ paths: [5, 1] }), a)).toBe(1)
    expect(gradientPathOf(EMPTY_SEL, a)).toBe(-1)
  })
})

describe('withPaths', () => {
  const both = sel({
    paths: [0, 1],
    nodes: [nodeKey(0, 1), nodeKey(1, 2)],
    stops: [stopKey(0, 0)],
    eases: [gradientEaseKey(0)],
  })

  it('drops nodes of paths no longer selected', () => {
    expect(withPaths(both, new Set([0]), a).nodes).toEqual(new Set([nodeKey(0, 1)]))
  })

  it('keeps stops and easings while the gradient path stays', () => {
    const s = withPaths(both, new Set([0]), a)
    expect(s.stops).toBe(both.stops)
    expect(s.eases).toBe(both.eases)
  })

  it('clears stops and easings when the gradient path changes', () => {
    const s = withPaths(both, new Set([1]), a)
    expect(plain(s)).toEqual({ paths: [1], nodes: [nodeKey(1, 2)], stops: [], eases: [] })
  })

  it('gives back the same selection when nothing changes', () => {
    expect(withPaths(both, new Set([1, 0]), a)).toBe(both)
  })
})

describe('withNodes and withStops', () => {
  it('give back the same selection when nothing changes', () => {
    const s = sel({ paths: [0], nodes: [nodeKey(0, 0)], stops: [stopKey(0, 1)] })
    expect(withNodes(s, new Set([nodeKey(0, 0)]))).toBe(s)
    expect(withStops(s, new Set([stopKey(0, 1)]), new Set())).toBe(s)
  })

  it('replace only their own sets', () => {
    const s = sel({ paths: [0], nodes: [nodeKey(0, 0)], stops: [stopKey(0, 1)] })
    const t = withStops(s, new Set(), new Set([stopEaseKey(0, 0)]))
    expect(t.paths).toBe(s.paths)
    expect(t.nodes).toBe(s.nodes)
    expect(plain(t)).toEqual({ paths: [0], nodes: [nodeKey(0, 0)], stops: [], eases: [stopEaseKey(0, 0)] })
  })
})

describe('escape', () => {
  const s = sel({ paths: [0], nodes: [nodeKey(0, 0)], stops: [stopKey(0, 1)], eases: [gradientEaseKey(0)] })

  it('clears the nodes first', () => {
    expect(plain(escape(s, a))).toEqual({ paths: [0], nodes: [], stops: [stopKey(0, 1)], eases: [gradientEaseKey(0)] })
  })

  it('then the paths, with the stops and easings', () => {
    expect(plain(escape(escape(s, a), a))).toEqual({ paths: [], nodes: [], stops: [], eases: [] })
  })

  it('leaves an empty selection as it is', () => {
    expect(escape(EMPTY_SEL, a)).toBe(EMPTY_SEL)
  })
})

describe('prune', () => {
  it('keeps what the scene still has, as the same selection', () => {
    const s = sel({
      paths: [0, 1],
      nodes: [nodeKey(0, 1), nodeKey(1, 2)],
      stops: [stopKey(1, 1)],
      eases: [gradientEaseKey(0), stopEaseKey(0, 0)],
    })
    expect(prune(s, a)).toBe(s)
  })

  it('drops paths, nodes, stops and easings past the end', () => {
    const s = sel({
      paths: [0, 2],
      nodes: [nodeKey(0, 2), nodeKey(0, 0)],
      stops: [stopKey(0, 2), stopKey(2, 0), stopKey(1, 0)],
      eases: [stopEaseKey(0, 1), stopEaseKey(0, 0)],
    })
    expect(plain(prune(s, a))).toEqual({
      paths: [0],
      nodes: [nodeKey(0, 0)],
      stops: [stopKey(1, 0)],
      eases: [stopEaseKey(0, 0)],
    })
  })

  it('drops nodes of paths not selected', () => {
    expect(plain(prune(sel({ paths: [0], nodes: [nodeKey(1, 0)] }), a))?.nodes).toEqual([])
  })

  it('drops a gradient easing once its gradient has no next one', () => {
    const one = analysis(scene.replace(/ {4}gradient 2 \{[^}]*\}\n/, ''))
    expect(one.paths[0].gradients).toHaveLength(1)
    const s = sel({ paths: [0], eases: [gradientEaseKey(0), stopEaseKey(0, 0)] })
    expect(plain(prune(s, one))?.eases).toEqual([stopEaseKey(0, 0)])
  })
})

describe('atCursor', () => {
  const pos = (needle: string, nth = 0) => at(scene, needle, nth)[0] + 1

  it('selects the path and the node the cursor is in', () => {
    expect(plain(atCursor(EMPTY_SEL, a, pos('node 10 10')))).toEqual({
      paths: [1],
      nodes: [nodeKey(1, 1)],
      stops: [],
      eases: [],
    })
  })

  it('selects a stop the cursor is in', () => {
    expect(plain(atCursor(EMPTY_SEL, a, pos('stop 8')))).toEqual({
      paths: [0],
      nodes: [],
      stops: [stopKey(1, 1)],
      eases: [],
    })
  })

  it('selects an easing between stops, with its stop, when in its ease= entry', () => {
    expect(plain(atCursor(EMPTY_SEL, a, pos('ease="linear"')))).toEqual({
      paths: [0],
      nodes: [],
      stops: [stopKey(0, 0)],
      eases: [stopEaseKey(0, 0)],
    })
  })

  it('selects an easing between gradients when in its ease= entry', () => {
    expect(plain(atCursor(EMPTY_SEL, a, pos('ease="ease-in"')))?.eases).toEqual([gradientEaseKey(0)])
  })

  it('selects just the path when the cursor is in no node', () => {
    expect(plain(atCursor(EMPTY_SEL, a, pos('loop')))).toEqual({ paths: [1], nodes: [], stops: [], eases: [] })
  })

  it('is null outside every path', () => {
    expect(atCursor(EMPTY_SEL, a, scene.length)).toBeNull()
  })

  it('gives back the same selection when it already is that', () => {
    const s = sel({ paths: [1], nodes: [nodeKey(1, 1)] })
    expect(atCursor(s, a, pos('node 10 10'))).toBe(s)
  })
})
