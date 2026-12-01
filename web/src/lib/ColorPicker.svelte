<script lang="ts">
  import { onMount } from 'svelte'
  import { css, cusp, cuspColors, rgb8AtHue } from './color'
  import type { Lch, Lcha } from './color'
  import { fmt, LCHA_DECIMALS, roundTo } from './format'
  import { Held } from './held.svelte'

  interface Props {
    /** The colour of the first selected stop, as OKLCH and alpha; null if no stop with a colour is selected. */
    color: Lcha | null
    /** How many stops are selected. */
    count: number
    /** Recently picked colours, newest first. */
    recent: Lch[]
    /** A drag starts, sets the colour and/or alpha of the selected stops (null leaves it), and ends. */
    onstart: () => void
    onchange: (lch: Lch | null, a: number | null) => void
    onend: () => void
    /** Sets the colour and/or alpha of the selected stops in one go. */
    onset: (lch: Lch | null, a: number | null) => void
  }
  let { color, count, recent, onstart, onchange, onend, onset }: Props = $props()

  let width = $state(0)
  let height = $state(0)
  let canvas = $state<HTMLCanvasElement>()
  let ramp = $state<HTMLDivElement>()

  /** The colour as last set here, shown until the scene catches up with it. */
  const live = new Held<Lcha>()
  const shown = $derived(live.value ?? color)

  /** Whether the scene's colour is the one set here, as written with LCHA_DECIMALS (hue doesn't matter without chroma). */
  function sameColor(set: Lcha, scene: Lcha) {
    const near = (i: number, tol: number) => Math.abs(set[i] - scene[i]) <= tol
    return near(0, 6e-4) && near(1, 6e-4) && (near(2, 0.06) || scene[1] < 1e-4) && near(3, 6e-3)
  }

  $effect(() => {
    if (!gesture) live.settle(color, sameColor)
  })

  /** Space below the wheel: alpha ramp, value inputs, recent colours. */
  const BELOW = 150
  const size = $derived(Math.max(100, Math.min(320, width - 16, height - BELOW)))
  const outer = $derived(size / 2 - 1)
  const inner = $derived(outer * 0.8)
  /** Radius the triangle's corners sit on. */
  const tri = $derived(inner - 4)

  const hue = $derived(shown?.[2] ?? 0)
  const tip = $derived(cusp(((hue % 360) + 360) % 360))

  /** The triangle's corners, relative to the centre: the cusp colour, white and black. */
  function corners(h: number, r: number) {
    const at = (deg: number) => {
      const a = (deg * Math.PI) / 180
      return [r * Math.cos(a), r * Math.sin(a)] as [number, number]
    }
    // Hue runs anticlockwise on screen, where y points down.
    return { p: at(-h), w: at(-h + 120), k: at(-h - 120) }
  }

  /**
   * How a point's barycentric weights for the cusp and white corners follow
   * from (x, y): `wp = px·x + py·y + p0`, `ww = wx·x + wy·y + w0`, and the
   * black corner's is what is left.
   */
  function barycentric(h: number, r: number) {
    const { p, w, k } = corners(h, r)
    const det = (w[1] - k[1]) * (p[0] - k[0]) + (k[0] - w[0]) * (p[1] - k[1])
    const [px, py] = [(w[1] - k[1]) / det, (k[0] - w[0]) / det]
    const [wx, wy] = [(k[1] - p[1]) / det, (p[0] - k[0]) / det]
    return { px, py, p0: -px * k[0] - py * k[1], wx, wy, w0: -wx * k[0] - wy * k[1] }
  }

  /** Barycentric weights of (x, y) for the cusp, white and black corners. */
  function weights(x: number, y: number, h: number, r: number): [number, number, number] {
    const b = barycentric(h, r)
    const wp = b.px * x + b.py * y + b.p0
    const ww = b.wx * x + b.wy * y + b.w0
    return [wp, ww, 1 - wp - ww]
  }

  function closestOnSegment(x: number, y: number, a: [number, number], b: [number, number]): [number, number] {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)))
    return [a[0] + t * dx, a[1] + t * dy]
  }

  /** (x, y) if it is in the triangle, else the closest point of the triangle to it. */
  function clampToTriangle(x: number, y: number, h: number, r: number): [number, number] {
    const [wp, ww, wk] = weights(x, y, h, r)
    if (wp >= 0 && ww >= 0 && wk >= 0) return [x, y]
    const { p, w, k } = corners(h, r)
    let best: [number, number] = p
    let bestD = Infinity
    for (const [a, b] of [
      [p, w],
      [w, k],
      [k, p],
    ] as const) {
      const q = closestOnSegment(x, y, a, b)
      const d = (q[0] - x) ** 2 + (q[1] - y) ** 2
      if (d < bestD) [best, bestD] = [q, d]
    }
    return best
  }

  /** Where a lightness and chroma sit in the triangle (clamped into it). */
  const marker = $derived.by(() => {
    if (!shown) return null
    const [l, c] = shown
    const wp = tip.c > 0 ? c / tip.c : 0
    const ww = l - wp * tip.l
    const { p, w, k } = corners(hue, tri)
    const wk = 1 - wp - ww
    const x = wp * p[0] + ww * w[0] + wk * k[0]
    const y = wp * p[1] + ww * w[1] + wk * k[1]
    return clampToTriangle(x, y, hue, tri)
  })

  /** Where the hue sits on the ring. */
  const hueMark = $derived.by(() => {
    const a = (-hue * Math.PI) / 180
    const mid = (outer + inner) / 2
    return [mid * Math.cos(a), mid * Math.sin(a)]
  })

  // --- Drawing the wheel

  let ring: { size: number; dpr: number; data: Uint8ClampedArray } | null = null

  function drawRing(px: number, dpr: number): Uint8ClampedArray {
    const table = cuspColors()
    const data = new Uint8ClampedArray(px * px * 4)
    const c = px / 2
    const [ro, ri] = [outer * dpr, inner * dpr]
    for (let y = 0; y < px; y++) {
      for (let x = 0; x < px; x++) {
        const dx = x + 0.5 - c
        const dy = y + 0.5 - c
        const d = Math.hypot(dx, dy)
        const cover = Math.min(1, Math.max(0, Math.min(d - ri, ro - d) + 0.5))
        if (cover <= 0) continue
        const h = ((-Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360
        const [r, g, b] = table[Math.round(h) % 360]
        const i = (y * px + x) * 4
        data[i] = r
        data[i + 1] = g
        data[i + 2] = b
        data[i + 3] = Math.round(cover * 255)
      }
    }
    return data
  }

  $effect(() => {
    if (!canvas) return
    const dpr = window.devicePixelRatio || 1
    const px = Math.round(size * dpr)
    if (canvas.width !== px) canvas.width = canvas.height = px
    if (!ring || ring.size !== px || ring.dpr !== dpr) ring = { size: px, dpr, data: drawRing(px, dpr) }
    const data = new Uint8ClampedArray(ring.data)
    // The triangle for the current hue: each pixel's weights give its lightness and chroma.
    const h = ((hue % 360) + 360) % 360
    const { l: tl, c: tc } = tip
    const c = px / 2
    const r = tri * dpr
    const pad = 1.5 / r
    // This runs on every hue change, so nothing here allocates per pixel. Measured at 320 px and 2× DPR
    // (V8, 2026-12): ~29 ms a frame with a tuple per pixel, ~2.6 ms now, under a 4 ms budget.
    const b = barycentric(h, tri)
    const paint = rgb8AtHue(h)
    for (let y = 0; y < px; y++) {
      for (let x = 0; x < px; x++) {
        const dx = x + 0.5 - c
        const dy = y + 0.5 - c
        if (dx * dx + dy * dy > r * r * 1.05) continue
        const wp = (b.px * dx + b.py * dy) / dpr + b.p0
        const ww = (b.wx * dx + b.wy * dy) / dpr + b.w0
        const edge = Math.min(wp, ww, 1 - wp - ww)
        if (edge < -pad) continue
        const p = Math.max(0, Math.min(1, wp))
        const w = Math.max(0, Math.min(1 - p, ww))
        const i = (y * px + x) * 4
        paint(p * tl + w, p * tc, data, i)
        data[i + 3] = Math.round(255 * Math.min(1, (edge + pad) / (2 * pad)))
      }
    }
    canvas.getContext('2d')!.putImageData(new ImageData(data, px, px), 0, 0)
  })

  // --- Pointer handling

  let gesture: { pointer: number; kind: 'hue' | 'tri' | 'alpha' } | null = null

  function begin(e: PointerEvent, kind: 'hue' | 'tri' | 'alpha') {
    if (!shown) return
    e.preventDefault()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    gesture = { pointer: e.pointerId, kind }
    live.hold([...shown])
    onstart()
    track(e)
  }

  function onWheelDown(e: PointerEvent) {
    if (e.button !== 0 || !shown) return
    const r = (e.currentTarget as Element).getBoundingClientRect()
    const x = e.clientX - r.left - size / 2
    const y = e.clientY - r.top - size / 2
    const d = Math.hypot(x, y)
    if (d >= inner - 2 && d <= outer + 4) begin(e, 'hue')
    else if (d < inner - 2) begin(e, 'tri')
  }

  function track(e: PointerEvent) {
    if (!gesture || e.pointerId !== gesture.pointer || !live.value) return
    const [l, c, h, a] = live.value
    if (gesture.kind === 'alpha') {
      const r = ramp!.getBoundingClientRect()
      const na = roundTo(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), LCHA_DECIMALS[3])
      if (na === a) return
      live.hold([l, c, h, na])
      onchange(null, na)
      return
    }
    const r = canvas!.getBoundingClientRect()
    const x = e.clientX - r.left - size / 2
    const y = e.clientY - r.top - size / 2
    if (gesture.kind === 'hue') {
      const nh = roundTo(((-Math.atan2(y, x) * 180) / Math.PI + 360) % 360, LCHA_DECIMALS[2])
      live.hold([l, c, nh, a])
      onchange([l, c, nh], null)
    } else {
      const [cx, cy] = clampToTriangle(x, y, h, tri)
      const [wp, ww] = weights(cx, cy, h, tri)
      const p = Math.max(0, Math.min(1, wp))
      const w = Math.max(0, Math.min(1 - p, ww))
      const [nl, nc] = [roundTo(p * tip.l + w, LCHA_DECIMALS[0]), roundTo(p * tip.c, LCHA_DECIMALS[1])]
      live.hold([nl, nc, h, a])
      onchange([nl, nc, h], null)
    }
  }

  function end(e: PointerEvent) {
    if (!gesture || e.pointerId !== gesture.pointer) return
    gesture = null
    onend()
    live.release()
  }

  // --- Typed values and recent colours

  function setValue(i: number, raw: string) {
    if (!shown) return
    const v = Number(raw)
    if (raw.trim() === '' || !Number.isFinite(v)) return
    const next: Lcha = [...shown]
    next[i] = i === 2 ? ((v % 360) + 360) % 360 : Math.max(0, i === 1 ? v : Math.min(1, v))
    live.hold(next)
    live.release()
    if (i === 3) onset(null, next[3])
    else onset([next[0], next[1], next[2]], null)
  }

  function pickRecent(lch: Lch) {
    if (!shown) return
    live.hold([...lch, shown[3]])
    live.release()
    onset(lch, null)
  }

  const FIELDS = [
    { label: 'L', step: 0.01, digits: LCHA_DECIMALS[0] },
    { label: 'C', step: 0.005, digits: LCHA_DECIMALS[1] },
    { label: 'H', step: 1, digits: LCHA_DECIMALS[2] },
    { label: 'α', step: 0.01, digits: LCHA_DECIMALS[3] },
  ]

  onMount(() => () => live.dispose())
</script>

<div class="picker" bind:clientWidth={width} bind:clientHeight={height}>
  {#if shown}
    {@const [l, c, h, a] = shown}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="wheel"
      style:width="{size}px"
      style:height="{size}px"
      onpointerdown={onWheelDown}
      onpointermove={track}
      onpointerup={end}
      onpointercancel={end}
      title="Drag on the ring to set the hue, in the triangle to set lightness and chroma"
    >
      <canvas bind:this={canvas} style:width="{size}px" style:height="{size}px"></canvas>
      <svg width={size} height={size} aria-hidden="true">
        <circle class="mark" cx={size / 2 + hueMark[0]} cy={size / 2 + hueMark[1]} r={(outer - inner) / 2 + 1} />
        {#if marker}
          <circle class="mark" class:dark={l > 0.6} cx={size / 2 + marker[0]} cy={size / 2 + marker[1]} r="6" />
        {/if}
      </svg>
    </div>

    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="ramp"
      bind:this={ramp}
      style:width="{size}px"
      onpointerdown={(e) => e.button === 0 && begin(e, 'alpha')}
      onpointermove={track}
      onpointerup={end}
      onpointercancel={end}
      title="Drag to set the alpha"
    >
      <div class="fill" style:background="linear-gradient(to right, {css(l, c, h, 0)}, {css(l, c, h, 1)})"></div>
      <div class="knob" style:left="{a * 100}%"></div>
    </div>

    <div class="values" style:width="{size}px">
      {#each FIELDS as f, i}
        <label>
          <span>{f.label}</span>
          <input
            type="number"
            step={f.step}
            min="0"
            max={i === 1 ? undefined : i === 2 ? 360 : 1}
            value={fmt(shown[i], f.digits)}
            onchange={(e) => setValue(i, e.currentTarget.value)}
          />
        </label>
      {/each}
    </div>
    {#if count > 1}
      <div class="note">Setting {count} stops</div>
    {/if}
  {:else}
    <div class="empty">
      {count ? 'The selected stop doesn’t give its colour as numbers' : 'Select a stop in the Gradients view to set its colour'}
    </div>
  {/if}

  {#if recent.length}
    <div class="recent" style:width="{shown ? size : Math.max(100, width - 16)}px">
      {#each recent as lch}
        <button
          class="swatch"
          style:background={css(...lch)}
          disabled={!shown}
          title="L {fmt(lch[0], LCHA_DECIMALS[0])} · C {fmt(lch[1], LCHA_DECIMALS[1])} · H {fmt(lch[2], LCHA_DECIMALS[2])}"
          aria-label="Use L {fmt(lch[0], LCHA_DECIMALS[0])}, C {fmt(lch[1], LCHA_DECIMALS[1])}, H {fmt(lch[2], LCHA_DECIMALS[2])}"
          onclick={() => pickRecent(lch)}
        ></button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .picker {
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
  }
  .empty {
    align-self: stretch;
    color: var(--muted);
    font-size: 12px;
  }
  .wheel {
    position: relative;
    flex: none;
    touch-action: none;
    cursor: crosshair;
  }
  .wheel canvas,
  .wheel svg {
    position: absolute;
    inset: 0;
  }
  .wheel svg {
    pointer-events: none;
  }
  .mark {
    fill: none;
    stroke: #fff;
    stroke-width: 2;
    filter: drop-shadow(0 0 1px rgb(0 0 0 / 0.8));
  }
  .mark.dark {
    stroke: #000;
    filter: drop-shadow(0 0 1px rgb(255 255 255 / 0.8));
  }
  .ramp,
  .swatch {
    background-color: #fff;
    background-image:
      linear-gradient(45deg, #ccc 25%, transparent 25%),
      linear-gradient(-45deg, #ccc 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #ccc 75%),
      linear-gradient(-45deg, transparent 75%, #ccc 75%);
    background-size: 10px 10px;
    background-position:
      0 0,
      0 5px,
      5px -5px,
      -5px 0;
  }
  .ramp {
    position: relative;
    flex: none;
    height: 16px;
    border-radius: 3px;
    box-shadow: inset 0 0 0 1px var(--border);
    cursor: ew-resize;
    touch-action: none;
  }
  .fill {
    position: absolute;
    inset: 0;
    border-radius: 3px;
  }
  .knob {
    position: absolute;
    top: -3px;
    bottom: -3px;
    width: 6px;
    margin-left: -3px;
    border-radius: 2px;
    background: #fff;
    box-shadow: 0 0 0 1px rgb(0 0 0 / 0.6);
    pointer-events: none;
  }
  .values {
    flex: none;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
  }
  .values label {
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
    font-size: 11px;
    color: var(--muted);
  }
  .values input {
    flex: 1;
    min-width: 0;
    width: 100%;
    padding-inline: 3px;
    font: 11px var(--mono);
    appearance: textfield;
    -moz-appearance: textfield;
  }
  .values input::-webkit-outer-spin-button,
  .values input::-webkit-inner-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }
  .note {
    font-size: 11px;
    color: var(--muted);
  }
  .recent {
    flex: none;
    display: grid;
    grid-template-columns: repeat(10, 1fr);
    gap: 3px;
  }
  .swatch {
    aspect-ratio: 1;
    min-width: 0;
    padding: 0;
    border: none;
    border-radius: 3px;
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.15);
    cursor: pointer;
  }
  .swatch:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .swatch:hover:not(:disabled) {
    box-shadow: 0 0 0 1.5px var(--accent);
  }
</style>
