import { describe, expect, it } from 'vitest'
import { pressSelect } from './click-select'

const plain = { ctrlKey: false, metaKey: false, shiftKey: false }
const ctrl = { ...plain, ctrlKey: true }
const meta = { ...plain, metaKey: true }
const shift = { ...plain, shiftKey: true }

describe('pressSelect', () => {
  it('toggles with Ctrl or Cmd', () => {
    for (const e of [ctrl, meta]) {
      expect(pressSelect(new Set(['a']), 'b', e)).toEqual({ next: new Set(['a', 'b']), deferred: false, replaced: false })
      expect(pressSelect(new Set(['a', 'b']), 'b', e)).toEqual({ next: new Set(['a']), deferred: false, replaced: false })
    }
  })

  it('adds with Shift', () => {
    expect(pressSelect(new Set(['a']), 'b', shift)).toEqual({ next: new Set(['a', 'b']), deferred: false, replaced: false })
    const sel = new Set(['a', 'b'])
    expect(pressSelect(sel, 'b', shift).next).toBe(sel)
  })

  it('keeps the selection on a plain press on a selected item, to narrow it on release', () => {
    const sel = new Set(['a', 'b'])
    const p = pressSelect(sel, 'b', plain)
    expect(p).toEqual({ next: sel, deferred: true, replaced: false })
    expect(p.next).toBe(sel)
  })

  it('selects an unselected item alone on a plain press', () => {
    expect(pressSelect(new Set(['a']), 'b', plain)).toEqual({ next: new Set(['b']), deferred: false, replaced: true })
    expect(pressSelect(new Set<string>(), 'b', plain)).toEqual({ next: new Set(['b']), deferred: false, replaced: true })
  })

  it('never changes the set it is given', () => {
    const sel = new Set(['a'])
    pressSelect(sel, 'b', ctrl)
    pressSelect(sel, 'a', ctrl)
    pressSelect(sel, 'b', shift)
    pressSelect(sel, 'b', plain)
    expect(sel).toEqual(new Set(['a']))
  })
})
