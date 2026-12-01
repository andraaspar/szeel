import { describe, expect, it } from 'vitest'
import {
  decimalsIn,
  easeNotString,
  easeText,
  deletePoint,
  gradientLinks,
  gradientSpans,
  insertPoint,
  layoutChanges,
  moveGradient,
  movePoint,
  moveStops,
  pathAt,
  segmentStarts,
  setEase,
  setStopColor,
  spanOf,
  toggleCusp,
} from './edits'
import type { EaseSite, PathInfo, PointInfo } from './types'
import { applyChanges, at, gradient, paths, point, stop } from './test-util'

describe('movePoint and toggleCusp', () => {
  const text = 'path {\n    node 1.5 2\n    cusp 3 4\n}\n'

  it('rewrites the coordinates', () => {
    expect(applyChanges(text, movePoint(point(text, 'node 1.5'), 7.25, -0.04, 1))).toBe(
      'path {\n    node 7.3 0\n    cusp 3 4\n}\n',
    )
  })

  it('swaps node and cusp', () => {
    expect(applyChanges(text, toggleCusp(point(text, 'node 1.5')))).toBe('path {\n    cusp 1.5 2\n    cusp 3 4\n}\n')
    expect(applyChanges(text, toggleCusp(point(text, 'cusp 3')))).toBe('path {\n    node 1.5 2\n    node 3 4\n}\n')
  })
})

describe('decimalsIn', () => {
  it('counts the decimals of a number', () => {
    const text = 'node 1 2.50 -0.125'
    expect(decimalsIn(text, at(text, '1'))).toBe(0)
    expect(decimalsIn(text, at(text, '2.50'))).toBe(2)
    expect(decimalsIn(text, at(text, '-0.125'))).toBe(3)
  })
})

describe('insertPoint', () => {
  const text = 'path {\n    node 0 0\n    node 10 20 // tip\n    node 30 0; node 40 5\n}\n'
  const [path] = paths(text)
  const insert = (after: number) => applyChanges(text, insertPoint(text, path, after, 7.4, 8))

  it('goes before the first point on its own line, keeping the indent', () => {
    expect(insert(-1)).toBe('path {\n    node 7 8\n    node 0 0\n    node 10 20 // tip\n    node 30 0; node 40 5\n}\n')
  })

  it('goes before the first point inline', () => {
    const t = 'path { node 0 0; node 10 0 }\n'
    expect(applyChanges(t, insertPoint(t, paths(t)[0], -1, 7, 8))).toBe('path { node 7 8; node 0 0; node 10 0 }\n')
  })

  it('goes on a new line after a point alone on its line', () => {
    expect(insert(0)).toBe('path {\n    node 0 0\n    node 7 8\n    node 10 20 // tip\n    node 30 0; node 40 5\n}\n')
  })

  it('goes after the comment of a point alone on its line', () => {
    expect(insert(1)).toBe('path {\n    node 0 0\n    node 10 20 // tip\n    node 7 8\n    node 30 0; node 40 5\n}\n')
  })

  it('goes inline after a point on a `;`-separated line', () => {
    expect(insert(2)).toBe('path {\n    node 0 0\n    node 10 20 // tip\n    node 30 0; node 7 8; node 40 5\n}\n')
    expect(insert(3)).toBe('path {\n    node 0 0\n    node 10 20 // tip\n    node 30 0; node 40 5; node 7 8\n}\n')
  })

  it('goes on a new line after a point alone on its line with a `;`', () => {
    const t = 'path {\n  node 0 0;\n  node 1 1;\n}\n'
    expect(applyChanges(t, insertPoint(t, paths(t)[0], 0, 7, 8))).toBe('path {\n  node 0 0;\n  node 7 8\n  node 1 1;\n}\n')
  })
})

describe('deletePoint', () => {
  const text = 'path {\n    node 0 0\n    node 30 0; node 40 5\n}\n'

  it('removes a point alone on its line, with its line', () => {
    expect(applyChanges(text, deletePoint(text, point(text, 'node 0 0')))).toBe('path {\n    node 30 0; node 40 5\n}\n')
  })

  it('removes an inline point and the `; ` after it', () => {
    expect(applyChanges(text, deletePoint(text, point(text, 'node 30 0')))).toBe('path {\n    node 0 0\n    node 40 5\n}\n')
  })

  it('removes a point on the last line with no newline after it', () => {
    const t = 'path {\n    node 0 0\n    node 5 5'
    expect(applyChanges(t, deletePoint(t, point(t, 'node 5 5')))).toBe('path {\n    node 0 0\n')
  })

  it('removes a point alone on its line with a `;`', () => {
    const t = 'path {\n    node 0 0;\n    node 5 5;\n}\n'
    expect(applyChanges(t, deletePoint(t, point(t, 'node 0 0')))).toBe('path {\n    node 5 5;\n}\n')
  })
})

describe('moveStops', () => {
  const text = 'gradient 1 {\n  stop 0 0.5 0.1 30\n  stop 5 0.5 0.1 30\n  stop 10 0.5 0.1 30\n  stop 15 0.5 0.1 30\n}\n'
  const g = gradient(text, 'gradient')
  const move = (moves: [number, number][], decimals = (_si: number) => 0) =>
    applyChanges(text, moveStops(g, new Map(moves), decimals))
  const distances = (t: string) => [...t.matchAll(/stop (\S+)/g)].map((m) => m[1])

  it('keeps distances at 0 or more', () => {
    expect(distances(move([[1, -3]]))).toEqual(['0', '0', '10', '15'])
  })

  it('keeps a stop at or above the one before it', () => {
    expect(distances(move([[2, 2]]))).toEqual(['0', '5', '5', '15'])
  })

  it('keeps a stop at or below the one after it', () => {
    expect(distances(move([[1, 12]]))).toEqual(['0', '10', '10', '15'])
  })

  it('keeps stops moved together in order', () => {
    expect(
      distances(
        move([
          [1, 12],
          [2, 11],
        ]),
      ),
    ).toEqual(['0', '12', '12', '15'])
  })

  it('changes only the stops moved', () => {
    const [from, to] = g.colors[1].args[0]
    expect(moveStops(g, new Map([[1, 6]]), () => 0)).toEqual([{ from, to, insert: '6' }])
  })

  it('skips stops without a distance but keeps the order across them', () => {
    const t = 'gradient 1 {\n  stop 0 0.5 0.1 30\n  stop "x" 0.5 0.1 30\n  stop 10 0.5 0.1 30\n}\n'
    const g2 = gradient(t, 'gradient')
    expect(g2.colors[1].d).toBe(null)
    const down = moveStops(g2, new Map([[2, -4]]), () => 0)
    expect(distances(applyChanges(t, down))).toEqual(['0', '"x"', '0'])
    const up = moveStops(g2, new Map([[0, 20]]), () => 0)
    expect(distances(applyChanges(t, up))).toEqual(['10', '"x"', '10'])
    expect(up).toHaveLength(1)
  })

  it('writes each stop with its own decimals', () => {
    const decimals = (si: number) => [0, 1, 2, 0][si]
    expect(
      distances(
        move(
          [
            [1, 7.26],
            [2, 12.346],
          ],
          decimals,
        ),
      ),
    ).toEqual(['0', '7.3', '12.35', '15'])
  })
})

describe('setStopColor', () => {
  const set = (t: string, lch: [number, number, number] | null, a: number | null) =>
    applyChanges(t, setStopColor(stop(t, 'stop'), lch, a))

  it('does nothing for a stop without numeric colour', () => {
    expect(setStopColor(stop('stop 0 "red"', 'stop'), [0.5, 0.1, 30], 0.5)).toEqual([])
    expect(setStopColor(stop('stop 0', 'stop'), null, 0.5)).toEqual([])
  })

  it('sets L, C and H with their decimals', () => {
    expect(set('stop 0 0.5 0.1 30 0.4', [0.12345, 0.2, 200.04], null)).toBe('stop 0 0.123 0.2 200 0.4')
  })

  it('adds a missing alpha only when it is not 1', () => {
    expect(setStopColor(stop('stop 0 0.5 0.1 30', 'stop'), null, 1)).toEqual([])
    expect(set('stop 0 0.5 0.1 30', null, 0.5)).toBe('stop 0 0.5 0.1 30 0.5')
    expect(set('stop 0 0.5 0.1 30 ease=in', null, 0.5)).toBe('stop 0 0.5 0.1 30 0.5 ease=in')
  })

  it('replaces an alpha that is there, even with 1', () => {
    expect(set('stop 0 0.5 0.1 30 0.4', null, 1)).toBe('stop 0 0.5 0.1 30 1')
  })

  it('clamps alpha to [0, 1]', () => {
    expect(set('stop 0 0.5 0.1 30 0.4', null, 1.7)).toBe('stop 0 0.5 0.1 30 1')
    expect(set('stop 0 0.5 0.1 30 0.4', null, -1)).toBe('stop 0 0.5 0.1 30 0')
    expect(set('stop 0 0.5 0.1 30', null, -1)).toBe('stop 0 0.5 0.1 30 0')
  })

  it('appends a new alpha to the hue change when the colour changes too', () => {
    const c = stop('stop 0 0.5 0.1 30', 'stop')
    const changes = setStopColor(c, [0.6, 0.12, 200], 0.5)
    expect(changes).toHaveLength(3)
    expect(changes[2]).toEqual({ from: c.args[3][0], to: c.args[3][1], insert: '200 0.5' })
    expect(applyChanges('stop 0 0.5 0.1 30', changes)).toBe('stop 0 0.6 0.12 200 0.5')
  })
})

describe('setEase', () => {
  const text = 'gradient 1 ease=in {\n  stop 0 0 0 0 target=1 // c\n  stop 2 0 0 0;\n}\n'
  const g = gradient(text, 'gradient')
  const [s0, s1] = g.colors
  const ease = (site: typeof g | typeof s0, v: string | null) => applyChanges(text, setEase(text, site, v))

  it('removes an entry with the whitespace before it', () => {
    expect(ease(g, null)).toBe('gradient 1 {\n  stop 0 0 0 0 target=1 // c\n  stop 2 0 0 0;\n}\n')
    expect(ease(g, 'no')).toBe('gradient 1 {\n  stop 0 0 0 0 target=1 // c\n  stop 2 0 0 0;\n}\n')
  })

  it('gives null for nothing to remove or the same value', () => {
    expect(setEase(text, s0, null)).toBe(null)
    expect(setEase(text, s0, 'no')).toBe(null)
    expect(setEase(text, g, 'in')).toBe(null)
  })

  it('replaces a value', () => {
    expect(ease(g, 'in-out')).toBe('gradient 1 ease=in-out {\n  stop 0 0 0 0 target=1 // c\n  stop 2 0 0 0;\n}\n')
  })

  it('adds a new entry after the last one', () => {
    expect(ease(s0, 'out')).toBe('gradient 1 ease=in {\n  stop 0 0 0 0 target=1 ease=out // c\n  stop 2 0 0 0;\n}\n')
    expect(ease(s1, 'yes')).toBe('gradient 1 ease=in {\n  stop 0 0 0 0 target=1 // c\n  stop 2 0 0 0 ease=yes;\n}\n')
  })

  it('quotes values that would not read back as the same string', () => {
    const entry = (v: string) => setEase(text, s1, v)!.insert
    expect(entry('in-out')).toBe(' ease=in-out')
    expect(entry('true')).toBe(' ease="true"')
    expect(entry('null')).toBe(' ease="null"')
    expect(entry('steps(4)')).toBe(' ease="steps(4)"')
    expect(entry('cubic-bezier(0.1, 0, 0.2, 1)')).toBe(' ease="cubic-bezier(0.1, 0, 0.2, 1)"')
  })

  it('reads a quoted value', () => {
    const t = 'stop 0 0 0 0 ease="steps(3)"'
    const s = stop(t, 'stop')
    expect(s.ease).toBe('steps(3)')
    expect(setEase(t, s, 'steps(3)')).toBe(null)
    expect(applyChanges(t, setEase(t, s, 'in'))).toBe('stop 0 0 0 0 ease=in')
  })
})

describe('layoutChanges', () => {
  const same = (from: string, to: string) => {
    const changes = layoutChanges(from, to)
    expect(changes).not.toBe(null)
    expect(applyChanges(from, changes!)).toBe(to)
    return changes!
  }

  it('gives nothing for the same text', () => {
    expect(layoutChanges('node 1 2', 'node 1 2')).toEqual([])
  })

  it('turns whitespace differences into changes', () => {
    expect(same('node 1 2', 'node  1\t2')).toHaveLength(2)
    same('path {\nnode 1 2\n}', 'path {\n    node 1 2\n}\n')
  })

  it('treats `;` and a newline alike', () => {
    expect(same('node 1 2; node 3 4', 'node 1 2\nnode 3 4')).toEqual([{ from: 8, to: 10, insert: '\n' }])
    same('a {\n  b\n  c\n}', 'a { b; c; }')
  })

  it('handles differences at the start and the end', () => {
    expect(same('  node 1 2', 'node 1 2\n')).toEqual([
      { from: 0, to: 2, insert: '' },
      { from: 10, to: 10, insert: '\n' },
    ])
    same('node 1 2;\n', ' node 1 2')
  })

  it('gives null for any other difference', () => {
    expect(layoutChanges('node 1 2', 'node 1 3')).toBe(null)
    expect(layoutChanges('node 1 2', 'node 1 2 3')).toBe(null)
    expect(layoutChanges('node 1 2 3', 'node 1 2')).toBe(null)
    expect(layoutChanges('a', 'b')).toBe(null)
  })
})

describe('moveGradient', () => {
  const open = 'path { node 0 0; node 9 0; gradient 1.5 { stop 0 0 0 0; } }'
  const loop = 'loop { node 0 0; node 9 0; node 9 9; gradient 1.5 { stop 0 0 0 0; }; gradient 3.2 { stop 0 0 0 0; } }'
  const move = (text: string, g: number, t: number, decimals: number) => {
    const [p] = paths(text)
    return moveGradient(p, p.gradients[g], t, decimals).insert
  }

  it('keeps a gradient of an open path in [0, 4)', () => {
    expect(move(open, 0, 1.234, 2)).toBe('1.23')
    expect(move(open, 0, -1, 2)).toBe('0')
    expect(move(open, 0, 5, 2)).toBe('3.99')
    expect(move(open, 0, 5, 0)).toBe('3')
    expect(move(open, 0, 3.9999, 3)).toBe('3.999')
  })

  it('keeps a gradient of a loop on its side', () => {
    expect(move(loop, 0, 2.7, 2)).toBe('1.99')
    expect(move(loop, 0, 0.2, 2)).toBe('1')
    expect(move(loop, 0, 1.75, 2)).toBe('1.75')
    expect(move(loop, 1, 2, 2)).toBe('3')
    expect(move(loop, 1, 4.5, 1)).toBe('3.9')
  })
})

describe('gradientLinks', () => {
  const pathWith = (kind: 'path' | 'loop', ts: number[]) =>
    paths(`${kind} { node 0 0; node 9 0; node 9 9; ${ts.map((t) => `gradient ${t} { stop 0 0 0 0; }`).join('; ')} }`)[0]

  it('links nothing on an open path with one gradient', () => {
    expect(gradientLinks(pathWith('path', [1]))).toEqual([])
    expect(gradientLinks(pathWith('path', []))).toEqual([])
  })

  it('links two gradients of an open path both ways, in order of t', () => {
    expect(gradientLinks(pathWith('path', [3, 1]))).toEqual([
      { g: 1, next: 0, from: 1, to: 3, lo: 0, period: 4 },
      { g: 0, next: 1, from: 3, to: 5, lo: 0, period: 4 },
    ])
  })

  it('links three gradients of an open path round in a loop', () => {
    expect(gradientLinks(pathWith('path', [0.5, 2, 3.5]))).toEqual([
      { g: 0, next: 1, from: 0.5, to: 2, lo: 0, period: 4 },
      { g: 1, next: 2, from: 2, to: 3.5, lo: 0, period: 4 },
      { g: 2, next: 0, from: 3.5, to: 4.5, lo: 0, period: 4 },
    ])
  })

  it('links each side of a loop on its own', () => {
    expect(gradientLinks(pathWith('loop', [1.2, 3.5, 1.8, 3.1]))).toEqual([
      { g: 0, next: 2, from: 1.2, to: 1.8, lo: 1, period: 1 },
      { g: 2, next: 0, from: 1.8, to: 2.2, lo: 1, period: 1 },
      { g: 3, next: 1, from: 3.1, to: 3.5, lo: 3, period: 1 },
      { g: 1, next: 3, from: 3.5, to: 4.1, lo: 3, period: 1 },
    ])
  })

  it('leaves out a side of a loop with one gradient', () => {
    expect(gradientLinks(pathWith('loop', [1.5, 3.5]))).toEqual([])
    expect(gradientLinks(pathWith('loop', [1.2, 1.8, 3.5])).map((l) => l.g)).toEqual([0, 1])
  })
})

describe('segmentStarts', () => {
  const pts = (...xy: [number, number][]) => ({ points: xy.map(([x, y]) => ({ x, y }) as PointInfo) }) as PathInfo

  it('skips repeated points', () => {
    expect(segmentStarts(pts([0, 0], [0, 0], [5, 5], [5, 5], [5, 5], [9, 0]))).toEqual([0, 2, 5])
  })

  it('keeps a point repeated further on', () => {
    expect(segmentStarts(pts([0, 0], [5, 5], [0, 0]))).toEqual([0, 1, 2])
  })

  it('works from the text', () => {
    const text = 'path { node 0 0; cusp 0 0; node 9 0 }'
    expect(segmentStarts(paths(text)[0])).toEqual([0, 2])
  })
})

describe('pathAt', () => {
  const text = 'group {\n  path {\n    node 0 0; node 1 1\n    mask { path { node 2 2; node 3 3 } }\n  }\n}\npath { node 5 5 }\n'
  const ps = paths(text)

  it('finds the paths', () => {
    expect(ps.map((p) => p.points[0].x)).toEqual([0, 2, 5])
  })

  it('gives the innermost path containing the position', () => {
    expect(pathAt(ps, at(text, 'node 0 0')[0])).toBe(0)
    expect(pathAt(ps, at(text, 'node 2 2')[0])).toBe(1)
    expect(pathAt(ps, at(text, 'mask')[0])).toBe(0)
    expect(pathAt(ps, at(text, 'node 5 5')[0])).toBe(2)
  })

  it('includes both ends of a path', () => {
    expect(pathAt(ps, ps[1].node[0])).toBe(1)
    expect(pathAt(ps, ps[1].node[1])).toBe(1)
  })

  it('gives -1 outside every path', () => {
    expect(pathAt(ps, 0)).toBe(-1)
    expect(pathAt([], 0)).toBe(-1)
  })
})

describe('gradientSpans and spanOf', () => {
  it('gives an open path one span, and a loop its two sides', () => {
    expect(gradientSpans(false)).toEqual([[0, 4]])
    expect(gradientSpans(true)).toEqual([
      [1, 2],
      [3, 4],
    ])
  })

  it('finds the span holding t, half-open', () => {
    expect(spanOf(false, 0)).toEqual([0, 4])
    expect(spanOf(false, 4)).toBeNull()
    expect(spanOf(true, 1)).toEqual([1, 2])
    expect(spanOf(true, 2)).toBeNull()
    expect(spanOf(true, 3.99)).toEqual([3, 4])
    expect(spanOf(true, 0.5)).toBeNull()
  })
})

describe('moveGradient off the sides of a loop', () => {
  const at = (t: number) => {
    const [p] = paths(`loop { node 0 0; node 9 0; node 9 9; gradient ${t} { stop 0 0 0 0; } }`)
    return moveGradient(p, p.gradients[0], 9, 2).insert
  }

  it('keeps a gradient on a cap to the nearest side, the later one at the middle', () => {
    expect(at(0.5)).toBe('1.99')
    expect(at(2.2)).toBe('1.99')
    expect(at(2.5)).toBe('3.99')
    expect(at(2.8)).toBe('3.99')
  })
})

describe('easeNotString and easeText', () => {
  const site = (ease: string | null, er: [number, number] | null): EaseSite => ({ ease, er, error: null, ea: 0 })

  it('tells an ease that is a string, missing, or not a string', () => {
    expect(easeNotString(site('ease-in', [0, 12]))).toBe(false)
    expect(easeNotString(site(null, null))).toBe(false)
    expect(easeNotString(site(null, [0, 6]))).toBe(true)
    expect(easeText(site('ease-in', [0, 12]))).toBe('ease-in')
    expect(easeText(site(null, null))).toBe('no (linear)')
    expect(easeText(site(null, [0, 6]))).toBe('not a string')
  })
})
