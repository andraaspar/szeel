<script lang="ts">
  import type { Snippet } from 'svelte'
  import Self from './Layout.svelte'
  import type { AreaNode, LayoutNode } from './layout'

  interface Props {
    node: LayoutNode
    /** Draws one area. */
    area: Snippet<[AreaNode]>
    onresize: (split: string, sizes: number[]) => void
  }
  let { node, area, onresize }: Props = $props()

  /** Width of the gap between areas, in pixels; keep in step with `.divider`. */
  const GAP = 4
  /** Smallest an area can be dragged to, in pixels. */
  const MIN = 60

  let box = $state<HTMLDivElement>()

  /** Drags the divider between children `i` and `i + 1`, trading size between just those two. */
  function onDividerDown(e: PointerEvent, i: number) {
    if (node.type !== 'split' || e.button !== 0 || !box) return
    e.preventDefault()
    const split = node
    const row = split.dir === 'row'
    const el = e.currentTarget as HTMLElement
    const r = box.getBoundingClientRect()
    const total = (row ? r.width : r.height) - GAP * (split.children.length - 1)
    if (total <= 0) return
    const start = row ? e.clientX : e.clientY
    const sizes = split.sizes
    const pair = sizes[i] + sizes[i + 1]
    const min = Math.min(MIN / total, pair / 2)
    el.setPointerCapture(e.pointerId)
    el.classList.add('dragging')

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      const d = ((row ? ev.clientX : ev.clientY) - start) / total
      const a = Math.min(pair - min, Math.max(min, sizes[i] + d))
      const next = [...sizes]
      next[i] = a
      next[i + 1] = pair - a
      onresize(split.id, next)
    }
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      el.classList.remove('dragging')
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', end)
      el.removeEventListener('pointercancel', end)
      el.removeEventListener('lostpointercapture', end)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', end)
    el.addEventListener('pointercancel', end)
    el.addEventListener('lostpointercapture', end)
  }
</script>

{#if node.type === 'area'}
  {@render area(node)}
{:else}
  <div class="split {node.dir}" bind:this={box}>
    {#each node.children as child, i (child.id)}
      {#if i > 0}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="divider" onpointerdown={(e) => onDividerDown(e, i - 1)}></div>
      {/if}
      <div class="cell" style:flex-grow={node.sizes[i]}>
        <Self node={child} {area} {onresize} />
      </div>
    {/each}
  </div>
{/if}

<style>
  .split {
    flex: 1;
    display: flex;
    min-width: 0;
    min-height: 0;
  }
  .split.row {
    flex-direction: row;
  }
  .split.column {
    flex-direction: column;
  }
  .cell {
    flex-basis: 0;
    flex-shrink: 1;
    display: flex;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }
  .divider {
    flex: 0 0 4px;
    touch-action: none;
  }
  .row > .divider {
    cursor: col-resize;
  }
  .column > .divider {
    cursor: row-resize;
  }
  .divider:hover,
  .divider:global(.dragging) {
    background: var(--accent);
  }
</style>
