<script lang="ts">
  import type { PathInfo, StopColor } from './types'
  import type { Lcha } from './color'
  import { gradientLinks } from './edits'
  import { gradientEaseKey, stopEaseKey, stopKey } from './keys'
  import type { EaseKey, StopKey } from './keys'
  import { easingOf, easingPath } from './easing'

  interface Props {
    /** The path whose gradients to show; null shows nothing. */
    path: PathInfo | null
    /** Selected stops, as `stopKey`s. */
    selected: Set<StopKey>
    /** Selected easings, as `gradientEaseKey`s and `stopEaseKey`s. */
    eases: Set<EaseKey>
    onselect: (stops: Set<StopKey>, eases: Set<EaseKey>) => void
    /**
     * A drag of the selected stops starts, moves, and ends. A move shifts the
     * gradients holding them by `dt` along `t` and the stops themselves by `dd`
     * pixels further from the path, rounded to `decimals`.
     */
    onmovestart: () => void
    onmove: (dt: number, dd: number, decimals: number) => void
    onmoveend: () => void
    /** Moves the selected stops by `dt` along `t` and `dd` in distance at once. */
    onnudge: (dt: number, dd: number) => void
    /** Sets the selected easings back to linear. */
    onclearease: () => void
  }
  let { path, selected, eases, onselect, onmovestart, onmove, onmoveend, onnudge, onclearease }: Props = $props()

  /** Room on the left for the distance labels, and on the right. */
  const PADL = 40
  const PADR = 16
  /** Above the strips, a lane for the easings between gradients. */
  const TOP = 30
  const LANE = 14
  const AXIS = 20
  /** Width of a gradient's strip, and size of a stop's handle. */
  const STRIP = 12
  const HW = 20
  const HH = 9
  /** Size of an easing's marker. */
  const EM = 14

  let width = $state(0)
  let height = $state(0)
  let host: HTMLElement

  const span = $derived(Math.max(1, width - PADL - PADR))
  const x = (t: number) => PADL + (t / 4) * span
  const bottom = $derived(height - AXIS - 4)
  const plot = $derived(Math.max(1, bottom - TOP))

  /** A step of 1, 2 or 5 times a power of ten, at least `v`. */
  function nice(v: number) {
    const p = 10 ** Math.floor(Math.log10(v))
    const m = v / p
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p
  }

  const farthest = $derived(Math.max(0, ...(path?.gradients.flatMap((g) => g.colors.map((c) => c.d ?? 0)) ?? [])))
  /** The scale stays put while dragging, so stops don't run away from the pointer. */
  let frozen = $state<number | null>(null)
  /** The distance at the top of the panel, leaving room above the farthest stop. */
  const scale = $derived(frozen ?? Math.max(1, farthest * 1.12))
  const y = (d: number) => bottom - (d / scale) * plot
  const grid = $derived.by(() => {
    const step = nice(scale / Math.max(1, Math.min(5, plot / 30)))
    const lines: number[] = []
    for (let d = 0; d <= scale + 1e-9; d += step) lines.push(Number(d.toPrecision(12)))
    return lines
  })

  /** Whether `t` is where the path has a gradient side or cap. */
  function valid(t: number) {
    if (!path) return false
    return path.closed ? (t >= 1 && t < 2) || (t >= 3 && t < 4) : t >= 0 && t < 4
  }

  function css(lcha: Lcha | null) {
    if (!lcha) return 'transparent'
    const [l, c, h, a] = lcha
    return `oklch(${l} ${c} ${h} / ${a})`
  }

  /** A strip's background: its stops at their distances, blended as the renderer does (in OKLCH). */
  function strip(colors: StopColor[]) {
    const stops = colors.filter((c) => c.lcha && c.d !== null).map((c) => `${css(c.lcha)} ${((c.d! / scale) * plot).toFixed(1)}px`)
    if (!stops.length) stops.push('transparent 0px')
    if (stops.length === 1) stops.push(stops[0])
    const list = stops.join(', ')
    // Older engines don't know `in oklch`; they get the sRGB blend instead.
    return [`to top, ${list}`, `in oklch to top, ${list}`].map((g) => `background-image: linear-gradient(${g}), var(--checker);`).join(' ')
  }

  /** Handles of a gradient's stops; stops at the same place step aside so each can be grabbed. */
  function handles(colors: StopColor[]) {
    let prev = -Infinity
    let shift = 0
    return colors.map((c, si) => {
      const hy = y(c.d ?? 0)
      shift = Math.abs(hy - prev) < HH ? shift + 1 : 0
      prev = hy
      return { c, si, hy, dx: shift * 12 }
    })
  }

  /** The easings between gradients: a line in the lane above from each gradient to the next, and a marker halfway. */
  const links = $derived.by(() => {
    if (!path) return []
    return gradientLinks(path).map((l) => {
      const end = l.lo + l.period
      const segs: [number, number][] = l.to <= end ? [[l.from, l.to]] : [[l.from, end], [l.lo, l.to - l.period]]
      const mid = (l.from + l.to) / 2
      return { ...l, segs, mid: mid >= end ? mid - l.period : mid }
    })
  })

  /** The markers of the easings between a gradient's stops, beside its strip, halfway between the stops. */
  function stopEases(colors: StopColor[]) {
    return colors.slice(0, -1).map((c, si) => {
      const [a, b] = [y(c.d ?? 0), y(colors[si + 1].d ?? 0)]
      return { c, si, top: Math.min(a, b), bottom: Math.max(a, b), my: (a + b) / 2 }
    })
  }

  /** How an easing's marker looks: its glyph, whether it is linear, and whether it is invalid. */
  function marker(value: string | null, er: unknown) {
    const e = easingOf(value)
    const bad = !e || (er !== null && value === null)
    return { d: e ? easingPath(e, 2.5, 2.5, EM - 5, EM - 5, 16) : '', linear: !bad && e?.kind === 'linear', bad }
  }

  // --- Pointer handling

  /** What a click with no drag does on release: keep only this stop or easing selected, or drop it. */
  type Click = { kind: 'stop'; key: StopKey } | { kind: 'ease'; key: EaseKey }

  type Gesture = {
    pointer: number
    x: number
    y: number
    moved: boolean
    click: Click | null
    /** Whether moving the pointer drags the selected stops. */
    drags: boolean
  }
  let gesture: Gesture | null = null

  const none = <K,>() => new Set<K>()

  function grab(e: PointerEvent, click: Click | null, drags = true) {
    host.setPointerCapture(e.pointerId)
    gesture = { pointer: e.pointerId, x: e.clientX, y: e.clientY, moved: false, click, drags }
  }

  function onHandleDown(e: PointerEvent, gi: number, si: number) {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    host.focus()
    const key = stopKey(gi, si)
    let click: Click | null = null
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected)
      if (!next.delete(key)) next.add(key)
      onselect(next, eases)
    } else if (e.shiftKey) {
      onselect(new Set([...selected, key]), eases)
    } else if (selected.has(key)) {
      click = { kind: 'stop', key } // Keep the selection for a drag; a plain click narrows it.
    } else {
      onselect(new Set([key]), none())
    }
    grab(e, click)
  }

  /** Clicking an easing's marker selects that easing, for the Easing view. */
  function onEaseDown(e: PointerEvent, key: EaseKey) {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    host.focus()
    let click: Click | null = null
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(eases)
      if (!next.delete(key)) next.add(key)
      onselect(selected, next)
    } else if (e.shiftKey) {
      onselect(selected, new Set([...eases, key]))
    } else if (eases.has(key)) {
      click = { kind: 'ease', key }
    } else {
      onselect(none(), new Set([key]))
    }
    grab(e, click, false)
  }

  /** Grabbing a strip takes the whole gradient. */
  function onStripDown(e: PointerEvent, gi: number) {
    if (e.button !== 0 || !path) return
    e.stopPropagation()
    e.preventDefault()
    host.focus()
    const keys = path.gradients[gi].colors.map((_, si) => stopKey(gi, si))
    if (e.ctrlKey || e.metaKey || e.shiftKey) onselect(new Set([...selected, ...keys]), eases)
    else onselect(new Set(keys), none())
    grab(e, null)
  }

  function onHandleDblClick(gi: number) {
    if (!path) return
    onselect(new Set(path.gradients[gi].colors.map((_, si) => stopKey(gi, si))), none())
  }

  function onBackgroundDown(e: PointerEvent) {
    if (e.button !== 0) return
    host.focus()
    if (!(e.ctrlKey || e.metaKey || e.shiftKey)) onselect(none(), none())
  }

  function onMove(e: PointerEvent) {
    if (!gesture || e.pointerId !== gesture.pointer) return
    let dx = e.clientX - gesture.x
    let dy = e.clientY - gesture.y
    if (!gesture.moved) {
      if (Math.abs(dx) + Math.abs(dy) < 3 || !selected.size || !gesture.drags) return
      gesture.moved = true
      frozen = scale
      onmovestart()
    }
    // Along one axis at a time, whichever the pointer has gone further in; both with Ctrl held.
    if (!(e.ctrlKey || e.metaKey)) {
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0
      else dx = 0
    }
    const perPx = scale / plot
    const decimals = Math.min(3, Math.max(0, Math.ceil(-Math.log10(perPx))))
    onmove((dx / span) * 4, (-dy / plot) * scale, decimals)
  }

  function onUp(e: PointerEvent) {
    if (!gesture || e.pointerId !== gesture.pointer) return
    const g = gesture
    gesture = null
    if (host.hasPointerCapture(e.pointerId)) host.releasePointerCapture(e.pointerId)
    if (g.moved) {
      frozen = null
      return onmoveend()
    }
    if (g.click) {
      // Clicking the only thing selected deselects it; one of several keeps it alone.
      const alone = selected.size + eases.size === 1
      const c = g.click
      if (c.kind === 'stop') onselect(alone ? none() : new Set([c.key]), none())
      else onselect(none(), alone ? none() : new Set([c.key]))
    }
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      onselect(none(), none())
      return
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && eases.size) {
      e.preventDefault()
      onclearease()
      return
    }
    if (!selected.size) return
    const big = e.shiftKey
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [big ? -0.1 : -0.01, 0],
      ArrowRight: [big ? 0.1 : 0.01, 0],
      ArrowUp: [0, big ? 10 : 1],
      ArrowDown: [0, big ? -10 : -1],
    }
    if (moves[e.key]) {
      e.preventDefault()
      onnudge(...moves[e.key])
    }
  }

  const TICKS = [0, 1, 2, 3, 4]
  const SPANS = [
    { from: 0, label: 'start' },
    { from: 1, label: 'left' },
    { from: 2, label: 'end' },
    { from: 3, label: 'right' },
  ]
  const fmtD = (d: number) => String(Number(d.toPrecision(6)))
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
    {#each grid as d}
      <div class="grid" style:top="{y(d)}px" style:left="{PADL - 4}px"></div>
      <span class="dist" style:top="{y(d)}px" style:width="{PADL - 8}px">{fmtD(d)}</span>
    {/each}
    <div class="axis" style:top="{height - AXIS}px">
      {#each TICKS as t}
        <span class="tick" style:left="{x(t)}px">{t}</span>
      {/each}
      {#each SPANS as s}
        <span class="span" class:off={!valid(s.from + 0.5)} style:left="{x(s.from + 0.5)}px">{s.label}</span>
      {/each}
    </div>
    {#each links as l (l.g)}
      {@const key = gradientEaseKey(l.g)}
      {@const g = path.gradients[l.g]}
      {@const m = marker(g.ease, g.er)}
      {@const sel = eases.has(key)}
      {#each l.segs as [a, b]}
        <div class="link" class:sel class:on={!m.linear} style:left="{x(a)}px" style:width="{x(b) - x(a)}px" style:top="{LANE}px"></div>
      {/each}
      <div
        class="ease"
        class:sel
        class:linear={m.linear}
        class:bad={m.bad}
        style:left="{x(l.mid) - EM / 2}px"
        style:top="{LANE - EM / 2}px"
        role="option"
        aria-selected={sel}
        tabindex="-1"
        title="easing from gradient {g.t} to gradient {path.gradients[l.next].t}: {g.ease ?? (g.er ? 'not a string' : 'no (linear)')}"
        onpointerdown={(e) => onEaseDown(e, key)}
      >
        <svg width={EM} height={EM} aria-hidden="true"><path d={m.d} /></svg>
      </div>
    {/each}
    {#each path.gradients as g, gi}
      {@const any = g.colors.some((_, si) => selected.has(stopKey(gi, si))) || g.colors.some((_, si) => eases.has(stopEaseKey(gi, si)))}
      <div class="gradient" class:any class:ignored={!valid(g.t)}>
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="strip"
          style="left: {x(g.t) - STRIP / 2}px; top: {TOP}px; height: {plot}px; {strip(g.colors)}"
          title="gradient {g.t}: drag to move it along t"
          onpointerdown={(e) => onStripDown(e, gi)}
        ></div>
        {#each stopEases(g.colors) as { c, si, top, bottom, my } (si)}
          {@const key = stopEaseKey(gi, si)}
          {@const m = marker(c.ease, c.er)}
          {@const sel = eases.has(key)}
          {@const ex = x(g.t) - HW / 2 - EM / 2 - 4}
          <div class="bracket" class:sel class:on={!m.linear} style:left="{ex}px" style:top="{top}px" style:height="{bottom - top}px"></div>
          <div
            class="ease"
            class:sel
            class:linear={m.linear}
            class:bad={m.bad}
            style:left="{ex - EM / 2}px"
            style:top="{my - EM / 2}px"
            role="option"
            aria-selected={sel}
            tabindex="-1"
            title="easing from stop {si} to stop {si + 1}: {c.ease ?? (c.er ? 'not a string' : 'no (linear)')}"
            onpointerdown={(e) => onEaseDown(e, key)}
          >
            <svg width={EM} height={EM} aria-hidden="true"><path d={m.d} /></svg>
          </div>
        {/each}
        {#each handles(g.colors) as { c, si, hy, dx } (si)}
          {@const sel = selected.has(stopKey(gi, si))}
          <div
            class="handle"
            class:sel
            class:bad={!c.lcha || c.d === null}
            style:left="{x(g.t) - HW / 2 + dx}px"
            style:top="{hy - HH / 2}px"
            style:--fill={css(c.lcha)}
            role="option"
            aria-selected={sel}
            tabindex="-1"
            title="stop {si} at {c.d ?? '?'}: drag sideways to move the gradient along t, up or down to change the distance (Ctrl: both)"
            onpointerdown={(e) => onHandleDown(e, gi, si)}
            ondblclick={() => onHandleDblClick(gi)}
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
    touch-action: none;
  }
  .empty {
    padding: 8px 10px;
    color: var(--muted);
    font-size: 12px;
  }
  .grid {
    position: absolute;
    right: 0;
    border-top: 1px solid var(--border);
    opacity: 0.6;
    pointer-events: none;
  }
  .dist {
    position: absolute;
    left: 0;
    transform: translateY(-50%);
    text-align: right;
    font: 10px var(--mono);
    color: var(--muted);
    pointer-events: none;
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
  .gradient.ignored {
    opacity: 0.35;
  }
  .gradient.any {
    position: relative;
    z-index: 1;
  }
  .gradients {
    /* A checkerboard under the colour layer, to show transparency. */
    --checker:
      linear-gradient(45deg, #ccc 25%, transparent 25%), linear-gradient(-45deg, #ccc 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #ccc 75%), linear-gradient(-45deg, transparent 75%, #ccc 75%);
  }
  .strip,
  .handle {
    position: absolute;
    background-color: #fff;
    background-size:
      100% 100%,
      8px 8px,
      8px 8px,
      8px 8px,
      8px 8px;
    background-position:
      0 0,
      0 0,
      0 4px,
      4px -4px,
      -4px 0;
  }
  .strip {
    width: 12px;
    border-radius: 2px;
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.12);
    cursor: ew-resize;
  }
  .handle {
    width: 20px;
    height: 9px;
    border-radius: 2px;
    background-image: linear-gradient(var(--fill), var(--fill)), var(--checker);
    box-shadow:
      0 0 0 1px rgb(0 0 0 / 0.7),
      0 0 0 2px rgb(255 255 255 / 0.5);
    cursor: move;
  }
  .handle.bad {
    box-shadow: 0 0 0 1.5px var(--error);
  }
  .link {
    position: absolute;
    height: 0;
    border-top: 1px dashed var(--muted);
    opacity: 0.45;
    pointer-events: none;
  }
  .link.on {
    border-top-style: solid;
    opacity: 0.8;
  }
  .bracket {
    position: absolute;
    width: 0;
    border-left: 1px dashed var(--muted);
    opacity: 0.45;
    pointer-events: none;
  }
  .bracket.on {
    border-left-style: solid;
    opacity: 0.8;
  }
  .link.sel,
  .bracket.sel {
    border-color: var(--accent);
    opacity: 1;
  }
  .ease {
    position: absolute;
    width: 14px;
    height: 14px;
    box-sizing: border-box;
    border-radius: 3px;
    background: var(--panel-2);
    box-shadow: 0 0 0 1px var(--border);
    cursor: pointer;
  }
  .ease svg {
    display: block;
  }
  .ease path {
    fill: none;
    stroke: var(--text);
    stroke-width: 1.3;
    stroke-linejoin: round;
  }
  .ease.linear {
    opacity: 0.55;
  }
  .ease.linear path {
    stroke: var(--muted);
  }
  .ease:hover {
    opacity: 1;
    box-shadow: 0 0 0 1px var(--muted);
  }
  .ease.bad {
    box-shadow: 0 0 0 1.5px var(--error);
  }
  .ease.sel {
    opacity: 1;
    box-shadow: 0 0 0 2px var(--accent);
    z-index: 2;
  }
  .ease.sel path {
    stroke: var(--accent);
  }
  .handle.sel {
    box-shadow:
      0 0 0 1px rgb(0 0 0 / 0.7),
      0 0 0 2.5px var(--accent);
    z-index: 1;
  }
</style>
