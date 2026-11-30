/**
 * The window's layout: a tree of areas, each showing one view, separated by
 * splits that divide their space between their children along a row or a column.
 *
 * Trees are kept normalized: no split has a single child or a child split in
 * its own direction, and a split's sizes are fractions that add up to 1.
 * Every function here returns a new tree rather than changing the one it's given.
 */

export type ViewKind = 'code' | 'preview' | 'problems' | 'elements' | 'gradients' | 'color' | 'easing'

export const VIEWS: readonly { kind: ViewKind; label: string }[] = [
  { kind: 'preview', label: 'Preview' },
  { kind: 'code', label: 'Code' },
  { kind: 'problems', label: 'Problems' },
  { kind: 'elements', label: 'Elements' },
  { kind: 'gradients', label: 'Gradients' },
  { kind: 'color', label: 'Color' },
  { kind: 'easing', label: 'Easing' },
]

/** `row` places children side by side; `column` stacks them. */
export type Dir = 'row' | 'column'

export type Side = 'left' | 'right' | 'up' | 'down'

export interface AreaNode {
  type: 'area'
  id: string
  view: ViewKind
}

export interface SplitNode {
  type: 'split'
  id: string
  dir: Dir
  children: LayoutNode[]
  /** Each child's share of the space, in the same order. */
  sizes: number[]
}

export type LayoutNode = AreaNode | SplitNode

function newId() {
  return Math.random().toString(36).slice(2, 10)
}

const area = (view: ViewKind): AreaNode => ({ type: 'area', id: newId(), view })

const split = (dir: Dir, children: LayoutNode[], sizes: number[]): SplitNode => ({
  type: 'split',
  id: newId(),
  dir,
  children,
  sizes,
})

/**
 * Code above problems on the left, the preview in the middle above gradients
 * and easing side by side, the element list above the colour picker on the right.
 */
export function defaultLayout(): LayoutNode {
  return split(
    'row',
    [
      split('column', [area('code'), area('problems')], [0.8, 0.2]),
      split('column', [area('preview'), split('row', [area('gradients'), area('easing')], [0.62, 0.38])], [0.68, 0.32]),
      split('column', [area('elements'), area('color')], [0.45, 0.55]),
    ],
    [0.3, 0.48, 0.22],
  )
}

export function areas(node: LayoutNode): AreaNode[] {
  return node.type === 'area' ? [node] : node.children.flatMap(areas)
}

export function normalize(node: LayoutNode): LayoutNode {
  if (node.type === 'area') return node
  const total = node.sizes.reduce((a, b) => a + b, 0)
  const children: LayoutNode[] = []
  const sizes: number[] = []
  node.children.forEach((c, i) => {
    const n = normalize(c)
    const s = total > 0 ? node.sizes[i] / total : 1 / node.children.length
    if (n.type === 'split' && n.dir === node.dir) {
      n.children.forEach((cc, j) => {
        children.push(cc)
        sizes.push(s * n.sizes[j])
      })
    } else {
      children.push(n)
      sizes.push(s)
    }
  })
  return children.length === 1 ? children[0] : { ...node, children, sizes }
}

/** Replaces the node with `id`, then normalizes the tree. */
function replace(root: LayoutNode, id: string, fn: (n: LayoutNode) => LayoutNode): LayoutNode {
  const walk = (n: LayoutNode): LayoutNode => {
    if (n.id === id) return fn(n)
    if (n.type === 'area') return n
    const children = n.children.map(walk)
    return children.every((c, i) => c === n.children[i]) ? n : { ...n, children }
  }
  return normalize(walk(root))
}

function findParent(root: LayoutNode, id: string): { parent: SplitNode; index: number } | null {
  if (root.type === 'area') return null
  const index = root.children.findIndex((c) => c.id === id)
  if (index >= 0) return { parent: root, index }
  for (const c of root.children) {
    const found = findParent(c, id)
    if (found) return found
  }
  return null
}

export function setView(root: LayoutNode, id: string, view: ViewKind): LayoutNode {
  return replace(root, id, (n) => ({ ...n, view }) as AreaNode)
}

/** Splits an area in two, the new half (right or below) showing the same view. */
export function splitArea(root: LayoutNode, id: string, dir: Dir): { root: LayoutNode; added: string } {
  let added = ''
  const next = replace(root, id, (n) => {
    const copy = area((n as AreaNode).view)
    added = copy.id
    return split(dir, [n, copy], [0.5, 0.5])
  })
  return { root: next, added }
}

/** The sides on which an area has a neighbouring area of the same width or height to merge with. */
export function mergeSides(root: LayoutNode, id: string): Side[] {
  const found = findParent(root, id)
  if (!found) return []
  const { parent, index } = found
  const [before, after]: Side[] = parent.dir === 'row' ? ['left', 'right'] : ['up', 'down']
  const sides: Side[] = []
  if (parent.children[index - 1]?.type === 'area') sides.push(before)
  if (parent.children[index + 1]?.type === 'area') sides.push(after)
  return sides
}

/** Grows an area over its neighbour on `side`, which goes away. */
export function mergeArea(root: LayoutNode, id: string, side: Side): LayoutNode {
  if (!mergeSides(root, id).includes(side)) return root
  const { parent, index } = findParent(root, id)!
  const other = side === 'left' || side === 'up' ? index - 1 : index + 1
  return removeChild(root, parent, other, index)
}

/** Removes an area, giving its space to the neighbour before it (or after it, if it's first). */
export function closeArea(root: LayoutNode, id: string): LayoutNode {
  const found = findParent(root, id)
  if (!found) return root
  const { parent, index } = found
  return removeChild(root, parent, index, index > 0 ? index - 1 : index + 1)
}

/** Removes `parent`'s child at `remove`, adding its size to the child at `grow`. */
function removeChild(root: LayoutNode, parent: SplitNode, remove: number, grow: number): LayoutNode {
  const sizes = [...parent.sizes]
  sizes[grow] += sizes[remove]
  return replace(root, parent.id, () => ({
    ...parent,
    children: parent.children.filter((_, i) => i !== remove),
    sizes: sizes.filter((_, i) => i !== remove),
  }))
}

export function resizeSplit(root: LayoutNode, id: string, sizes: number[]): LayoutNode {
  return replace(root, id, (n) => ({ ...n, sizes }) as SplitNode)
}

/** Reads back a stored layout; null if it isn't a valid one. */
export function parseLayout(value: unknown): LayoutNode | null {
  const ids = new Set<string>()
  const check = (n: unknown): LayoutNode | null => {
    if (!n || typeof n !== 'object') return null
    const o = n as Record<string, unknown>
    if (typeof o.id !== 'string' || ids.has(o.id)) return null
    ids.add(o.id)
    if (o.type === 'area') {
      return VIEWS.some((v) => v.kind === o.view) ? { type: 'area', id: o.id, view: o.view as ViewKind } : null
    }
    if (
      o.type !== 'split' ||
      (o.dir !== 'row' && o.dir !== 'column') ||
      !Array.isArray(o.children) ||
      !Array.isArray(o.sizes) ||
      o.children.length === 0 ||
      o.sizes.length !== o.children.length ||
      !o.sizes.every((s) => typeof s === 'number' && s > 0 && Number.isFinite(s))
    ) {
      return null
    }
    const children = o.children.map(check)
    if (children.some((c) => !c)) return null
    return { type: 'split', id: o.id, dir: o.dir, children: children as LayoutNode[], sizes: [...(o.sizes as number[])] }
  }
  const root = check(value)
  return root && normalize(root)
}
