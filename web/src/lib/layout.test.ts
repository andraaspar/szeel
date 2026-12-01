import { describe, expect, it } from 'vitest'
import {
  areas,
  closeArea,
  defaultLayout,
  mergeArea,
  mergeSides,
  normalize,
  parseLayout,
  resizeSplit,
  setView,
  splitArea,
  type AreaNode,
  type LayoutNode,
  type SplitNode,
  type ViewKind,
} from './layout'

const area = (id: string, view: ViewKind = 'code'): AreaNode => ({ type: 'area', id, view })
const split = (id: string, dir: 'row' | 'column', children: LayoutNode[], sizes: number[]): SplitNode => ({
  type: 'split',
  id,
  dir,
  children,
  sizes,
})

/** A tree as nested arrays of views, with sizes rounded, for comparing shapes. */
function shape(n: LayoutNode): unknown {
  if (n.type === 'area') return n.view
  return { [n.dir]: n.children.map(shape), sizes: n.sizes.map((s) => Math.round(s * 1e9) / 1e9) }
}

/** The id of the area showing `view`. */
const idOf = (root: LayoutNode, view: ViewKind) => areas(root).find((a) => a.view === view)!.id

describe('defaultLayout', () => {
  it('shows every view once', () => {
    expect(
      areas(defaultLayout())
        .map((a) => a.view)
        .sort(),
    ).toEqual(['code', 'color', 'easing', 'elements', 'gradients', 'preview', 'problems'])
  })

  it('is normalized', () => {
    const d = defaultLayout()
    expect(shape(normalize(d))).toEqual(shape(d))
  })
})

describe('splitArea and closeArea', () => {
  for (const dir of ['row', 'column'] as const) {
    for (const view of ['code', 'problems', 'gradients', 'color'] as const) {
      it(`splitting ${view} along a ${dir} and closing the new half gives the original back`, () => {
        const root = defaultLayout()
        const { root: next, added } = splitArea(root, idOf(root, view), dir)
        expect(areas(next)).toHaveLength(areas(root).length + 1)
        expect(areas(next).find((a) => a.id === added)?.view).toBe(view)
        expect(shape(closeArea(next, added))).toEqual(shape(root))
      })
    }
  }

  it('splits into halves, flattening into a parent split of the same direction', () => {
    const root = split('r', 'column', [area('a'), area('b', 'preview')], [0.8, 0.2])
    expect(shape(splitArea(root, 'a', 'column').root)).toEqual({ column: ['code', 'code', 'preview'], sizes: [0.4, 0.4, 0.2] })
    expect(shape(splitArea(root, 'a', 'row').root)).toEqual({
      column: [{ row: ['code', 'code'], sizes: [0.5, 0.5] }, 'preview'],
      sizes: [0.8, 0.2],
    })
  })

  it('splits a lone area', () => {
    expect(shape(splitArea(area('a'), 'a', 'row').root)).toEqual({ row: ['code', 'code'], sizes: [0.5, 0.5] })
  })

  it('gives a closed area’s space to the one before it, or after it if first', () => {
    const root = split('r', 'row', [area('a', 'code'), area('b', 'preview'), area('c', 'color')], [0.2, 0.3, 0.5])
    expect(shape(closeArea(root, 'b'))).toEqual({ row: ['code', 'color'], sizes: [0.5, 0.5] })
    expect(shape(closeArea(root, 'a'))).toEqual({ row: ['preview', 'color'], sizes: [0.5, 0.5] })
  })

  it('leaves a lone area', () => {
    const root = area('a')
    expect(closeArea(root, 'a')).toBe(root)
  })
})

describe('normalize', () => {
  it('flattens nested splits in the same direction', () => {
    const root = split('r', 'row', [area('a'), split('s', 'row', [area('b', 'preview'), area('c', 'color')], [0.5, 0.5])], [0.5, 0.5])
    expect(shape(normalize(root))).toEqual({ row: ['code', 'preview', 'color'], sizes: [0.5, 0.25, 0.25] })
  })

  it('flattens at any depth', () => {
    const inner = split('t', 'row', [area('c', 'color'), area('d', 'easing')], [1, 3])
    const root = split('r', 'row', [area('a'), split('s', 'column', [split('u', 'column', [area('b', 'preview'), inner], [1, 1])], [1])], [1, 1])
    expect(shape(normalize(root))).toEqual({
      row: ['code', { column: ['preview', { row: ['color', 'easing'], sizes: [0.25, 0.75] }], sizes: [0.5, 0.5] }],
      sizes: [0.5, 0.5],
    })
  })

  it('flattens a split left with one child into its grandparent', () => {
    const inner = split('t', 'row', [area('c', 'color'), area('d', 'easing')], [1, 3])
    const root = split('r', 'row', [area('a'), split('s', 'column', [inner], [1])], [1, 1])
    expect(shape(normalize(root))).toEqual({ row: ['code', 'color', 'easing'], sizes: [0.5, 0.125, 0.375] })
  })

  it('keeps splits in the other direction', () => {
    const root = split('r', 'row', [area('a'), split('s', 'column', [area('b', 'preview'), area('c', 'color')], [1, 1])], [1, 1])
    expect(shape(normalize(root))).toEqual({ row: ['code', { column: ['preview', 'color'], sizes: [0.5, 0.5] }], sizes: [0.5, 0.5] })
  })

  it('replaces a split with one child by the child', () => {
    expect(normalize(split('r', 'row', [area('a')], [0.3]))).toEqual(area('a'))
  })

  it('shares out sizes that add up to nothing', () => {
    expect(shape(normalize(split('r', 'row', [area('a'), area('b')], [0, 0])))).toEqual({ row: ['code', 'code'], sizes: [0.5, 0.5] })
  })
})

describe('mergeSides and mergeArea', () => {
  const root = defaultLayout()

  it('lists neighbouring areas only', () => {
    expect(mergeSides(root, idOf(root, 'code'))).toEqual(['down'])
    expect(mergeSides(root, idOf(root, 'problems'))).toEqual(['up'])
    expect(mergeSides(root, idOf(root, 'gradients'))).toEqual(['right'])
    expect(mergeSides(root, idOf(root, 'easing'))).toEqual(['left'])
    expect(mergeSides(root, idOf(root, 'preview'))).toEqual([])
    expect(mergeSides(area('a'), 'a')).toEqual([])
    const three = split('r', 'row', [area('a'), area('b'), area('c')], [1, 1, 1])
    expect(mergeSides(three, 'b')).toEqual(['left', 'right'])
  })

  it('grows an area over its neighbour', () => {
    const merged = mergeArea(root, idOf(root, 'gradients'), 'right')
    expect(areas(merged).map((a) => a.view)).not.toContain('easing')
    expect(shape(merged)).toEqual({
      row: [
        { column: ['code', 'problems'], sizes: [0.8, 0.2] },
        { column: ['preview', 'gradients'], sizes: [0.68, 0.32] },
        { column: ['elements', 'color'], sizes: [0.45, 0.55] },
      ],
      sizes: [0.3, 0.48, 0.22],
    })
    const three = split('r', 'row', [area('a', 'code'), area('b', 'preview'), area('c', 'color')], [0.2, 0.3, 0.5])
    expect(shape(mergeArea(three, 'b', 'left'))).toEqual({ row: ['preview', 'color'], sizes: [0.5, 0.5] })
    expect(shape(mergeArea(three, 'b', 'right'))).toEqual({ row: ['code', 'preview'], sizes: [0.2, 0.8] })
  })

  it('leaves the tree alone for a side with no area to merge with', () => {
    expect(mergeArea(root, idOf(root, 'preview'), 'down')).toBe(root)
    expect(mergeArea(root, idOf(root, 'code'), 'left')).toBe(root)
  })
})

describe('resizeSplit and setView', () => {
  it('sets sizes as fractions', () => {
    const root = split('r', 'row', [area('a'), area('b'), area('c')], [1, 1, 1])
    expect(shape(resizeSplit(root, 'r', [1, 1, 2]))).toEqual({ row: ['code', 'code', 'code'], sizes: [0.25, 0.25, 0.5] })
  })

  it('resizes a nested split only', () => {
    const root = defaultLayout()
    const id = (root as SplitNode).children[0].id
    const next = resizeSplit(root, id, [0.5, 0.5]) as SplitNode
    expect((next.children[0] as SplitNode).sizes).toEqual([0.5, 0.5])
    expect(shape(next.children[1])).toEqual(shape((root as SplitNode).children[1]))
  })

  it('changes an area’s view, keeping its id', () => {
    const root = defaultLayout()
    const id = idOf(root, 'code')
    const next = setView(root, id, 'preview')
    expect(areas(next).find((a) => a.id === id)?.view).toBe('preview')
    expect(areas(root).find((a) => a.id === id)?.view).toBe('code')
  })
})

describe('parseLayout', () => {
  it('reads back the default layout unchanged', () => {
    const d = defaultLayout()
    expect(parseLayout(JSON.parse(JSON.stringify(d)))).toEqual(d)
  })

  it('normalizes what it reads', () => {
    const stored = split('r', 'row', [area('a'), split('s', 'row', [area('b'), area('c')], [1, 1])], [2, 2])
    expect(shape(parseLayout(stored)!)).toEqual({ row: ['code', 'code', 'code'], sizes: [0.5, 0.25, 0.25] })
  })

  it('rejects anything that is not a layout', () => {
    const bad: unknown[] = [
      null,
      'area',
      42,
      [],
      {},
      { type: 'area', view: 'code' },
      { type: 'area', id: 1, view: 'code' },
      { type: 'area', id: 'a', view: 'nope' },
      { type: 'box', id: 'a', view: 'code' },
      split('r', 'diagonal' as 'row', [area('a')], [1]),
      split('r', 'row', [], []),
      split('r', 'row', [area('a'), area('b')], [1]),
      split('r', 'row', [area('a'), area('b')], [1, 0]),
      split('r', 'row', [area('a'), area('b')], [1, -1]),
      split('r', 'row', [area('a'), area('b')], [1, Infinity]),
      split('r', 'row', [area('a'), area('b')], [1, NaN]),
      split('r', 'row', [area('a'), area('b')], [1, '1' as unknown as number]),
      { type: 'split', id: 'r', dir: 'row', children: 'ab', sizes: [1] },
      split('r', 'row', [area('a'), area('a')], [1, 1]),
      split('a', 'row', [area('a'), area('b')], [1, 1]),
      split('r', 'row', [area('a'), { type: 'area', id: 'b', view: 'nope' } as unknown as AreaNode], [1, 1]),
    ]
    for (const v of bad) expect(parseLayout(v), JSON.stringify(v)).toBe(null)
  })
})
