<script lang="ts">
  import { onMount } from 'svelte'
  import { applyEasing, easingPath, formatEasing, KEYWORDS, LINEAR, parseEasing } from './easing'
  import type { Easing, StepPosition } from './easing'
  import { css, lerpOklch } from './color'

  type Lcha = [number, number, number, number]

  interface Props {
    /** The first selected easing's `ease` value; null for none (linear). */
    value: string | null
    /** Whether it has an `ease` that isn't a string. */
    notString: boolean
    /** How many easings are selected. */
    count: number
    /** What the first selected easing is between, e.g. "stop 0 → stop 1". */
    label: string
    /** The colours it eases from and to, for the ramp; null for a grey ramp. */
    from: Lcha | null
    to: Lcha | null
    /** A drag starts, sets the selected easings to a value, and ends. */
    onstart: () => void
    onchange: (value: string) => void
    onend: () => void
    /** Sets the selected easings to a value in one go. */
    onset: (value: string) => void
  }
  let { value, notString, count, label, from, to, onstart, onchange, onend, onset }: Props = $props()

  let width = $state(0)
  let height = $state(0)

  /** The value as last set here, shown until the scene catches up with it. */
  let live = $state<string | null>(null)
  let liveTimer: ReturnType<typeof setTimeout> | undefined
  const shownValue = $derived(live ?? value)
  const parsed = $derived(notString && live === null ? 'it must be a string' : shownValue === null ? LINEAR : parseEasing(shownValue))
  const easing = $derived<Easing | null>(typeof parsed === 'string' ? null : parsed)
  const error = $derived(typeof parsed === 'string' ? parsed : null)

  $effect(() => {
    if (live !== null && !gesture && (value ?? 'no') === live) live = null
  })

  function hold(v: string) {
    clearTimeout(liveTimer)
    live = v
  }

  function release() {
    clearTimeout(liveTimer)
    // Should the scene never show this value (e.g. the edit was refused), stop holding it.
    liveTimer = setTimeout(() => (live = null), 1500)
  }

  function set(e: Easing) {
    const v = formatEasing(e)
    hold(v)
    release()
    onset(v)
  }

  // --- Layout: the graph beside the controls or above them, whichever lets it be bigger.

  let controlsHeight = $state(0)
  const CONTROLS_WIDTH = 230
  const clamp = (v: number, lo: number, hi: number) => Math.round(Math.max(lo, Math.min(hi, v)))
  /** The graph's width and height above the controls, and beside them. */
  const above = $derived.by(() => {
    const w = clamp(width - 16, 100, 420)
    return [w, clamp(height - 24 - controlsHeight, 100, w)]
  })
  const beside = $derived.by(() => {
    const h = clamp(height - 16, 100, 420)
    return [clamp(width - 28 - CONTROLS_WIDTH, 100, h * 1.5), h]
  })
  const wide = $derived(Math.min(...beside) > Math.min(...above))
  const [gw, gh] = $derived(wide ? beside : above)
  const PAD = 14
  const RAMP = 14
  /** The graph's plot, above the ramp. */
  const plotW = $derived(gw - 2 * PAD)
  const plotH = $derived(gh - 2 * PAD - RAMP - 8)

  /** Bézier control points, or where they'd be for a linear easing: dragging them makes it a curve. */
  const handles = $derived.by(() => {
    if (easing?.kind === 'bezier') return easing
    if (easing?.kind === 'linear') return { kind: 'bezier' as const, x1: 1 / 3, y1: 1 / 3, x2: 2 / 3, y2: 2 / 3 }
    return null
  })

  /** The range of y shown: 0 to 1 and the control points, kept still while dragging. */
  let frozen = $state<[number, number] | null>(null)
  const yRange = $derived.by((): [number, number] => {
    if (frozen) return frozen
    const ys = handles ? [handles.y1, handles.y2] : []
    return [Math.min(0, ...ys) - 0.08, Math.max(1, ...ys) + 0.08]
  })
  const gx = (v: number) => PAD + v * plotW
  const gy = (v: number) => PAD + ((yRange[1] - v) / (yRange[1] - yRange[0])) * plotH

  const curve = $derived.by(() => {
    if (!easing) return ''
    const [x0, y0] = [gx(0), gy(1)]
    return easingPath(easing, x0, y0, gx(1) - x0, gy(0) - y0, 120)
  })

  /** The ramp: the colours blended along the easing, as the renderer does. */
  const ramp = $derived.by(() => {
    const e = easing ?? LINEAR
    const [a, b]: [Lcha, Lcha] = from && to ? [from, to] : [[0.2, 0, 0, 1], [0.95, 0, 0, 1]]
    const n = 48
    const stops: string[] = []
    if (e.kind === 'steps') {
      // Hard edges at the jumps.
      for (let i = 0; i <= e.n; i++) {
        const x0 = i / e.n
        const x1 = Math.min(1, (i + 1) / e.n)
        const c = css(...lerpOklch(a, b, applyEasing(e, x0)))
        stops.push(`${c} ${(x0 * 100).toFixed(2)}%`, `${c} ${(x1 * 100).toFixed(2)}%`)
      }
    } else {
      for (let i = 0; i <= n; i++) stops.push(`${css(...lerpOklch(a, b, applyEasing(e, i / n)))} ${((i / n) * 100).toFixed(2)}%`)
    }
    return `linear-gradient(to right, ${stops.join(', ')}), var(--checker)`
  })

  // --- Dragging the control points

  let gesture = $state<{ pointer: number; which: 1 | 2; start: { x1: number; y1: number; x2: number; y2: number } } | null>(null)
  let svg = $state<SVGSVGElement>()

  function onHandleDown(e: PointerEvent, which: 1 | 2) {
    if (e.button !== 0 || !handles) return
    e.preventDefault()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    gesture = { pointer: e.pointerId, which, start: { ...handles } }
    frozen = yRange
    onstart()
  }

  function onHandleMove(e: PointerEvent) {
    if (!gesture || e.pointerId !== gesture.pointer) return
    const r = svg!.getBoundingClientRect()
    const round = (v: number) => Math.round(v * 100) / 100
    const vx = round(Math.min(1, Math.max(0, (e.clientX - r.left - PAD) / plotW)))
    const vy = round(yRange[1] - ((e.clientY - r.top - PAD) / plotH) * (yRange[1] - yRange[0]))
    const p = { ...(easing?.kind === 'bezier' ? easing : gesture.start) }
    if (gesture.which === 1) [p.x1, p.y1] = [vx, vy]
    else [p.x2, p.y2] = [vx, vy]
    const v = formatEasing({ kind: 'bezier', ...p })
    if (v === live) return
    hold(v)
    onchange(v)
  }

  function onHandleUp(e: PointerEvent) {
    if (!gesture || e.pointerId !== gesture.pointer) return
    gesture = null
    frozen = null
    release()
    onend()
  }

  // --- Presets and fields

  const PRESETS = [...KEYWORDS.slice(0, 5), { value: 'steps(4)', label: 'Steps', easing: { kind: 'steps', n: 4, pos: 'end' } as Easing }, ...KEYWORDS.slice(5)]
  const current = $derived(easing ? formatEasing(easing) : null)
  const isSteps = $derived(easing?.kind === 'steps' && current !== 'step-start' && current !== 'step-end')

  function pickPreset(p: (typeof PRESETS)[number]) {
    // "Steps" keeps the steps already set.
    if (p.label === 'Steps' && isSteps) return
    set(p.easing)
  }

  const glyph = (e: Easing) => easingPath(e, 2, 2, 14, 14, 20)

  const fmtNum = (v: number) => String(Number(v.toFixed(3)))

  function setBezier(i: number, raw: string) {
    const v = Number(raw)
    if (!handles || raw.trim() === '' || !Number.isFinite(v)) return
    const p = { ...handles }
    const k = (['x1', 'y1', 'x2', 'y2'] as const)[i]
    p[k] = k.startsWith('x') ? Math.min(1, Math.max(0, v)) : v
    set(p)
  }

  function setSteps(n: number, pos: StepPosition) {
    if (!Number.isFinite(n)) return
    n = Math.max(pos === 'none' ? 2 : 1, Math.min(1000, Math.round(n)))
    set({ kind: 'steps', n, pos })
  }

  const POSITIONS: { pos: StepPosition; label: string }[] = [
    { pos: 'end', label: 'jump-end' },
    { pos: 'start', label: 'jump-start' },
    { pos: 'none', label: 'jump-none' },
    { pos: 'both', label: 'jump-both' },
  ]

  let typed = $state<string | null>(null)
  let typedError = $state<string | null>(null)

  function setTyped(raw: string) {
    typed = null
    const v = raw.trim()
    const e = v === '' ? LINEAR : parseEasing(v)
    if (typeof e === 'string') {
      typedError = e
      return
    }
    typedError = null
    set(e)
  }

  onMount(() => () => clearTimeout(liveTimer))
</script>

<div class="easing" class:wide bind:clientWidth={width} bind:clientHeight={height}>
  {#if count}
    <div class="graph" style:width="{gw}px">
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <svg bind:this={svg} width={gw} height={gh} onpointermove={onHandleMove} onpointerup={onHandleUp} onpointercancel={onHandleUp}>
        <rect class="box" x={gx(0)} y={gy(1)} width={plotW} height={gy(0) - gy(1)} />
        {#each [0.25, 0.5, 0.75] as v}
          <line class="grid" x1={gx(v)} x2={gx(v)} y1={gy(1)} y2={gy(0)} />
          <line class="grid" x1={gx(0)} x2={gx(1)} y1={gy(v)} y2={gy(v)} />
        {/each}
        <line class="diagonal" x1={gx(0)} y1={gy(0)} x2={gx(1)} y2={gy(1)} />
        {#if handles}
          <line class="arm" x1={gx(0)} y1={gy(0)} x2={gx(handles.x1)} y2={gy(handles.y1)} />
          <line class="arm" x1={gx(1)} y1={gy(1)} x2={gx(handles.x2)} y2={gy(handles.y2)} />
        {/if}
        <path class="curve" d={curve} />
        {#if handles}
          {#each [1, 2] as const as which}
            {@const [hx, hy] = which === 1 ? [handles.x1, handles.y1] : [handles.x2, handles.y2]}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <circle
              class="handle"
              class:active={gesture?.which === which}
              cx={gx(hx)}
              cy={gy(hy)}
              r="6"
              onpointerdown={(e) => onHandleDown(e, which)}
            >
              <title>Drag to shape the curve ({fmtNum(hx)}, {fmtNum(hy)})</title>
            </circle>
          {/each}
        {/if}
      </svg>
      <div class="ramp" style:left="{PAD}px" style:width="{plotW}px" style:top="{gh - PAD - RAMP}px" style:height="{RAMP}px" style:background-image={ramp}></div>
    </div>

    <div class="controls" bind:clientHeight={controlsHeight} style:min-width="{wide ? CONTROLS_WIDTH : 0}px">
      <div class="what">
        {label}{#if count > 1}<span class="note"> · setting {count} easings</span>{/if}
      </div>
      <div class="presets">
        {#each PRESETS as p}
          {@const on = p.label === 'Steps' ? isSteps : current === p.value}
          <button class:on title="{p.label} ({p.value})" aria-label={p.label} aria-pressed={on} onclick={() => pickPreset(p)}>
            <svg width="18" height="18" aria-hidden="true"><path d={glyph(p.easing)} /></svg>
          </button>
        {/each}
      </div>

      {#if handles}
        <div class="fields four">
          {#each ['x1', 'y1', 'x2', 'y2'] as const as k, i}
            <label>
              <span>{k}</span>
              <input
                type="number"
                step="0.01"
                min={k.startsWith('x') ? 0 : undefined}
                max={k.startsWith('x') ? 1 : undefined}
                value={fmtNum(handles[k])}
                onchange={(e) => setBezier(i, e.currentTarget.value)}
              />
            </label>
          {/each}
        </div>
      {:else if easing?.kind === 'steps'}
        {@const s = easing}
        <div class="fields">
          <label>
            <span>steps</span>
            <input type="number" step="1" min="1" value={s.n} onchange={(e) => setSteps(Number(e.currentTarget.value), s.pos)} />
          </label>
          <label>
            <span>jump</span>
            <select value={s.pos} onchange={(e) => setSteps(s.n, e.currentTarget.value as StepPosition)}>
              {#each POSITIONS as p}
                <option value={p.pos}>{p.label}</option>
              {/each}
            </select>
          </label>
        </div>
      {/if}

      <label class="text">
        <span>ease</span>
        <input
          type="text"
          spellcheck="false"
          value={typed ?? (notString && live === null ? '' : (shownValue ?? 'no'))}
          placeholder={notString ? 'not a string' : 'no'}
          oninput={(e) => ((typed = e.currentTarget.value), (typedError = null))}
          onchange={(e) => setTyped(e.currentTarget.value)}
          onkeydown={(e) => e.key === 'Escape' && ((typed = null), (typedError = null), e.currentTarget.blur())}
        />
      </label>
      {#if typedError ?? error}
        <div class="error">{typedError ?? `Not a valid easing: ${error}`}</div>
      {/if}
    </div>
  {:else}
    <div class="empty">Select an easing in the Gradients view: a marker between two stops, or between two gradients above them</div>
  {/if}
</div>

<style>
  .easing {
    height: 100%;
    overflow: auto;
    padding: 8px;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    background: var(--panel);
    user-select: none;
    /* A checkerboard under the ramp, to show transparency. */
    --checker:
      linear-gradient(45deg, #ccc 25%, transparent 25%), linear-gradient(-45deg, #ccc 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #ccc 75%), linear-gradient(-45deg, transparent 75%, #ccc 75%);
  }
  .easing.wide {
    flex-direction: row;
    align-items: flex-start;
    gap: 12px;
  }
  .empty {
    align-self: stretch;
    color: var(--muted);
    font-size: 12px;
  }
  .graph {
    position: relative;
    flex: none;
  }
  .graph svg {
    display: block;
    overflow: visible;
    touch-action: none;
  }
  .box {
    fill: var(--panel-2);
    stroke: var(--border);
  }
  .grid {
    stroke: var(--border);
    stroke-width: 1;
    opacity: 0.6;
  }
  .diagonal {
    stroke: var(--muted);
    stroke-dasharray: 3 3;
    opacity: 0.5;
  }
  .arm {
    stroke: var(--muted);
    stroke-width: 1;
  }
  .curve {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2;
    stroke-linejoin: round;
  }
  .handle {
    fill: var(--panel);
    stroke: var(--text);
    stroke-width: 1.5;
    cursor: move;
  }
  .handle:hover,
  .handle.active {
    stroke: var(--accent);
    fill: var(--accent);
  }
  .ramp {
    position: absolute;
    border-radius: 2px;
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
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.12);
  }
  .controls {
    flex: 1;
    min-width: 0;
    align-self: stretch;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: 340px;
  }
  .easing:not(.wide) .controls {
    align-self: center;
    width: 100%;
  }
  .what {
    font-size: 12px;
  }
  .note,
  .fields span,
  .text span {
    color: var(--muted);
  }
  .presets {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .presets button {
    display: flex;
    padding: 2px 4px;
  }
  .presets button.on {
    border-color: var(--accent);
    color: var(--accent);
  }
  .presets svg {
    flex: none;
  }
  .presets path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.3;
    stroke-linejoin: round;
  }
  .fields {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 4px;
  }
  .fields.four {
    grid-template-columns: repeat(4, 1fr);
  }
  .fields label,
  .text {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    font-size: 11px;
  }
  .fields input,
  .fields select,
  .text input {
    flex: 1;
    min-width: 0;
    width: 100%;
    font: 11px var(--mono);
  }
  .fields select {
    padding: 2px 4px;
  }
  .fields input {
    padding-inline: 3px;
    appearance: textfield;
    -moz-appearance: textfield;
  }
  .fields input::-webkit-outer-spin-button,
  .fields input::-webkit-inner-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }
  .error {
    font-size: 11px;
    color: var(--error);
  }
</style>
