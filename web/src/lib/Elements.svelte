<script lang="ts">
  import { tick } from 'svelte'
  import type { Element } from './types'

  interface Props {
    elements: Element[]
    selected: Set<number>
    /** Selects these paths, replacing the selection or adding to it. */
    onselect: (paths: Set<number>) => void
  }
  let { elements, selected, onselect }: Props = $props()

  interface Row {
    el: Element
    /** Position in the tree, e.g. "0/2/1"; stable while the structure is. */
    key: string
    depth: number
    paths: number[]
  }

  /** Keys of the expanded elements. */
  let expanded = $state.raw(new Set<string>())
  /** Key of the row last clicked without shift, where a shift-click range starts. */
  let anchor: string | null = null

  function pathsIn(el: Element, out: number[] = []): number[] {
    if (el.path !== null) out.push(el.path)
    for (const c of el.children) pathsIn(c, out)
    return out
  }

  /** Every element with an id, for finding what a `use` draws. */
  const byId = $derived.by(() => {
    const m = new Map<string, Element>()
    const walk = (els: Element[]) =>
      els.forEach((e) => {
        if (e.id !== null && !m.has(e.id)) m.set(e.id, e)
        walk(e.children)
      })
    walk(elements)
    return m
  })

  const rows = $derived.by(() => {
    const out: Row[] = []
    const walk = (els: Element[], prefix: string, depth: number) =>
      els.forEach((el, i) => {
        const key = prefix + i
        const target = el.kind === 'use' && el.target !== null ? byId.get(el.target) : undefined
        out.push({ el, key, depth, paths: target ? pathsIn(target) : pathsIn(el) })
        if (el.children.length && expanded.has(key)) walk(el.children, key + '/', depth + 1)
      })
    walk(elements, '', 0)
    return out
  })

  function toggle(key: string, e: MouseEvent) {
    e.stopPropagation()
    const next = new Set(expanded)
    if (!next.delete(key)) next.add(key)
    expanded = next
  }

  function click(row: Row, e: MouseEvent) {
    const add = e.ctrlKey || e.metaKey
    if (e.shiftKey && anchor !== null) {
      const a = rows.findIndex((r) => r.key === anchor)
      const b = rows.indexOf(row)
      if (a >= 0) {
        const next = new Set(add ? selected : [])
        for (const r of rows.slice(Math.min(a, b), Math.max(a, b) + 1)) r.paths.forEach((p) => next.add(p))
        onselect(next)
        return
      }
    }
    anchor = row.key
    if (add) {
      const next = new Set(selected)
      const all = row.paths.length > 0 && row.paths.every((p) => selected.has(p))
      row.paths.forEach((p) => (all ? next.delete(p) : next.add(p)))
      onselect(next)
    } else {
      // Clicking the row that is the whole selection deselects it.
      const only = row.paths.length === selected.size && row.paths.every((p) => selected.has(p))
      onselect(new Set(only ? [] : row.paths))
    }
  }

  /** Expands every element that holds path `p`, so its row shows. */
  export function reveal(p: number) {
    const next = new Set(expanded)
    const walk = (els: Element[], prefix: string): boolean =>
      els.some((el, i) => {
        const key = prefix + i
        if (el.path === p) return true
        if (walk(el.children, key + '/')) return next.add(key), true
        return false
      })
    walk(elements, '')
    expanded = next
    tick().then(() => list?.querySelector('.row.sel')?.scrollIntoView({ block: 'nearest' }))
  }

  let list = $state<HTMLElement>()

  function rowState(row: Row): 'sel' | 'part' | '' {
    if (!row.paths.length) return ''
    const n = row.paths.filter((p) => selected.has(p)).length
    return n === row.paths.length ? 'sel' : n ? 'part' : ''
  }
</script>

<div class="elements" bind:this={list}>
  <div class="head">Elements</div>
  {#if !rows.length}<div class="empty">No elements</div>{/if}
  {#each rows as row (row.key)}
    {@const s = rowState(row)}
    {@const el = row.el}
    <button
      class="row kind-{el.kind} {s}"
      style:padding-left="{6 + row.depth * 14}px"
      onclick={(e) => click(row, e)}
      title={el.kind === 'use' ? `Selects the paths of "${el.target}"` : undefined}
    >
      {#if el.children.length}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <span class="twisty" onclick={(e) => toggle(row.key, e)}>{expanded.has(row.key) ? '▾' : '▸'}</span>
      {:else}
        <span class="twisty"></span>
      {/if}
      <span class="kind">{el.kind}</span>
      {#if el.kind === 'use'}
        <span class="id">"{el.target ?? '?'}"</span>
      {:else if el.id !== null}
        <span class="id">{el.id}</span>
      {/if}
      {#if el.path !== null}<span class="num">{el.path + 1}</span>{/if}
    </button>
  {/each}
</div>

<style>
  .elements {
    height: 100%;
    overflow: auto;
    background: var(--panel);
    font-size: 12px;
    user-select: none;
  }
  .head {
    position: sticky;
    top: 0;
    padding: 6px 10px;
    color: var(--muted);
    background: var(--panel);
    border-bottom: 1px solid var(--border);
    font-weight: 600;
  }
  .empty {
    padding: 8px 10px;
    color: var(--muted);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    border: none;
    border-radius: 0;
    background: none;
    padding: 3px 8px 3px 6px;
    text-align: left;
    color: var(--text);
    font: 12px var(--mono);
  }
  .row:hover {
    background: var(--active-line);
  }
  .row.part {
    background: rgb(92 200 255 / 0.08);
  }
  .row.sel {
    background: var(--selection);
  }
  .twisty {
    width: 10px;
    flex: none;
    color: var(--muted);
    cursor: pointer;
  }
  .kind {
    color: var(--syn-keyword);
  }
  .kind-group .kind,
  .kind-defs .kind {
    color: var(--role-defs);
  }
  .kind-mask .kind,
  .kind-unmask .kind {
    color: var(--role-mask);
  }
  .kind-use {
    color: var(--muted);
  }
  .id {
    color: var(--syn-string);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .num {
    margin-left: auto;
    color: var(--muted);
    font-size: 10px;
  }
</style>
