<script lang="ts">
  import type { PathInfo } from './types'
  import { stopKey } from './edits'

  interface Props {
    /** The path whose gradients to show; null shows nothing. */
    path: PathInfo | null
    /** Selected stops, as `stopKey`s. */
    selected: Set<string>
    onselect: (stops: Set<string>) => void
    /** A drag of the gradients holding the selected stops starts, moves by `dt` along `t`, and ends. */
    onmovestart: () => void
    onmove: (dt: number) => void
    onmoveend: () => void
    /** Moves the gradients holding the selected stops by `dt` at once. */
    onnudge: (dt: number) => void
  }
  let { path, selected, onselect, onmovestart, onmove, onmoveend, onnudge }: Props = $props()

  const PAD = 16
  const SWATCH = 18
  const AXIS = 20

  let width = $state(0)
  let height = $state(0)
  let host: HTMLElement

  const span = $derived(Math.max(1, width - 2 * PAD))
  const x = (t: number) => PAD + (t / 4) * span
  const tallest = $derived(Math.max(1, ...(path?.gradients.map((g) => g.colors.length) ?? [])))
  /** Swatch height: full size, or less so the tallest stack fits. */
  const sh = $derived(Math.max(4, Math.min(SWATCH, (height - AXIS - 8) / tallest)))

  /** Whether `t` is where the path has a gradient side or cap. */
  function valid(t: number) {
    if (!path) return false
    return path.closed ? (t >= 1 && t < 2) || (t >= 3 && t < 4) : t >= 0 && t < 4
  }

  function css(lcha: [number, number, number, number] | null) {
    if (!lcha) return 'transparent'
    const [l, c, h, a] = lcha
    return `oklch(${l} ${c} ${h} / ${a})`
  }

  // --- Pointer handling

  type Gesture = { x: number; moved: boolean; /** Stop to keep alone (or drop) if this was a click. */ click: string | null }
  let gesture: Gesture | null = null

  function onSwatchDown(e: PointerEvent, gi: number, si: number) {
    if (e.button !== 0) return
    e.stopPropagation()
    host.focus()
    const key = stopKey(gi, si)
    let click: string | null = null
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected)
      if (!next.delete(key)) next.add(key)
      onselect(next)
    } else if (e.shiftKey) {
      onselect(new Set([...selected, key]))
    } else if (selected.has(key)) {
      click = key // Keep the selection for a drag; a plain click narrows it.
    } else {
      onselect(new Set([key]))
    }
    host.setPointerCapture(e.pointerId)
    gesture = { x: e.clientX, moved: false, click }
  }

  function onSwatchDblClick(gi: number) {
    if (!path) return
    onselect(new Set(path.gradients[gi].colors.map((_, si) => stopKey(gi, si))))
  }

  function onBackgroundDown(e: PointerEvent) {
    if (e.button !== 0) return
    host.focus()
    if (!(e.ctrlKey || e.metaKey || e.shiftKey)) onselect(new Set())
  }

  function onMove(e: PointerEvent) {
    if (!gesture) return
    const dx = e.clientX - gesture.x
    if (!gesture.moved) {
      if (Math.abs(dx) < 3 || !selected.size) return
      gesture.moved = true
      onmovestart()
    }
    onmove((dx / span) * 4)
  }

  function onUp(e: PointerEvent) {
    if (!gesture) return
    const g = gesture
    gesture = null
    if (host.hasPointerCapture(e.pointerId)) host.releasePointerCapture(e.pointerId)
    if (g.moved) return onmoveend()
    if (g.click) {
      // Clicking the only selected stop deselects it; one of several keeps it alone.
      onselect(selected.size === 1 ? new Set() : new Set([g.click]))
    }
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      onselect(new Set())
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && selected.size) {
      e.preventDefault()
      const step = e.shiftKey ? 0.1 : 0.01
      onnudge(e.key === 'ArrowLeft' ? -step : step)
    }
  }

  const TICKS = [0, 1, 2, 3, 4]
  const SPANS = [
    { from: 0, label: 'start' },
    { from: 1, label: 'left' },
    { from: 2, label: 'end' },
    { from: 3, label: 'right' },
  ]
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  class="gradients"
  bind:this={host}
  bind:clientWidth={width}
  bind:clientHeight={height}
  tabindex="0"
  role="listbox"
  aria-label="Gradients"
  aria-multiselectable="true"
  onpointerdown={onBackgroundDown}
  onpointermove={onMove}
  onpointerup={onUp}
  onpointercancel={onUp}
  onkeydown={onKey}
>
  {#if path}
    <div class="axis" style:top="{height - AXIS}px">
      {#each TICKS as t}
        <span class="tick" style:left="{x(t)}px">{t}</span>
      {/each}
      {#each SPANS as s}
        <span class="span" class:off={!valid(s.from + 0.5)} style:left="{x(s.from + 0.5)}px">{s.label}</span>
      {/each}
    </div>
    {#each path.gradients as g, gi}
      {@const any = g.colors.some((_, si) => selected.has(stopKey(gi, si)))}
      <div
        class="stack"
        class:any
        class:ignored={!valid(g.t)}
        style:left="{x(g.t) - SWATCH / 2}px"
        style:bottom="{AXIS + 4}px"
        title="gradient {g.t}"
      >
        {#each g.colors as c, si}
          {@const sel = selected.has(stopKey(gi, si))}
          <div
            class="swatch"
            class:sel
            class:bad={!c.lcha}
            style:height="{sh}px"
            style:background={css(c.lcha)}
            role="option"
            aria-selected={sel}
            tabindex="-1"
            onpointerdown={(e) => onSwatchDown(e, gi, si)}
            ondblclick={() => onSwatchDblClick(gi)}
          ></div>
        {/each}
      </div>
    {/each}
  {:else}
    <div class="empty">Select a path to see its gradients</div>
  {/if}
</div>

<style>
  .gradients {
    position: relative;
    height: 100%;
    overflow: hidden;
    background: var(--panel);
    user-select: none;
    outline: none;
  }
  .empty {
    padding: 8px 10px;
    color: var(--muted);
    font-size: 12px;
  }
  .axis {
    position: absolute;
    left: 0;
    right: 0;
    height: 20px;
    font: 10px var(--mono);
    color: var(--muted);
    pointer-events: none;
  }
  .tick,
  .span {
    position: absolute;
    top: 4px;
    transform: translateX(-50%);
  }
  .span {
    font-family: var(--sans);
    opacity: 0.7;
  }
  .span.off {
    opacity: 0.25;
  }
  .stack {
    position: absolute;
    width: 18px;
    display: flex;
    /* Stop 0 sits at the bottom, next to the path; later stops lie further out. */
    flex-direction: column-reverse;
    gap: 1px;
  }
  .stack.ignored {
    opacity: 0.35;
  }
  .stack.any {
    z-index: 1;
  }
  .swatch {
    flex: none;
    border-radius: 2px;
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.12);
    cursor: ew-resize;
  }
  .swatch.bad {
    box-shadow: inset 0 0 0 1px var(--error);
  }
  .swatch.sel {
    box-shadow:
      0 0 0 1.5px var(--accent),
      inset 0 0 0 1px rgb(0 0 0 / 0.5);
  }
</style>
