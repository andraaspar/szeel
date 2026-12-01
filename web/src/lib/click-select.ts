/**
 * What pressing on an item does to a selection of items of its kind:
 * Ctrl/Cmd toggles it, Shift adds it, a plain press on a selected item keeps
 * the selection (for a drag) and a plain press on anything else selects it alone.
 */

export interface Modifiers {
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

export interface Press<K> {
  /** The selection after the press; `sel` itself if it stays. */
  next: Set<K>
  /** Whether a release without a drag should narrow the selection to `key`. */
  deferred: boolean
  /** Whether `next` replaces the selection, so selections of other kinds should be dropped. */
  replaced: boolean
}

/** The selection after pressing on `key`. */
export function pressSelect<K>(sel: Set<K>, key: K, e: Modifiers): Press<K> {
  if (e.ctrlKey || e.metaKey) {
    const next = new Set(sel)
    if (!next.delete(key)) next.add(key)
    return { next, deferred: false, replaced: false }
  }
  if (e.shiftKey) return { next: sel.has(key) ? sel : new Set([...sel, key]), deferred: false, replaced: false }
  if (sel.has(key)) return { next: sel, deferred: true, replaced: false }
  return { next: new Set([key]), deferred: false, replaced: true }
}
