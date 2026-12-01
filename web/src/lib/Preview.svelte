<script lang="ts">
  import { onMount } from 'svelte'
  import type { Analysis, PathInfo } from './types'
  import type { Rendered } from './renderer'
  import { segmentStarts } from './edits'
  import { nodeKey } from './keys'
  import type { NodeKey } from './keys'

  type Pt = { x: number; y: number }

  /** Where the view was, so it comes back there when its area is rebuilt. */
  export interface PreviewMemory {
    zoom?: number
    tx?: number
    ty?: number
    /** The scene size the view was fitted to. */
    size?: string
  }

  interface Props {
    memory: PreviewMemory
    analysis: Analysis
    rendered: Rendered | null
    stale: boolean
    showOverlay: boolean
    /** Paths selected for editing; only these are outlined. */
    paths: Set<number>
    /** Selected nodes, as `nodeKey`s, on selected paths. */
    nodes: Set<NodeKey>
    /** The transformation centre, in scene coordinates. */
    pivot: Pt
    onnodes: (nodes: Set<NodeKey>) => void
    /** Starts moving these nodes; `onmove` gives the offset from where they were. */
    onmovestart: (nodes: NodeKey[]) => void
    onmove: (dx: number, dy: number, decimals: number) => void
    onmoveend: () => void
    oninsert: (path: number, after: number, x: number, y: number) => void
    ondelete: (nodes: NodeKey[]) => void
    oncusp: (nodes: NodeKey[]) => void
    onnudge: (dx: number, dy: number) => void
    onpivot: (p: Pt) => void
    onescape: () => void
  }
  let {
    memory,
    analysis,
    rendered,
    stale,
    showOverlay,
    paths,
    nodes,
    pivot,
    onnodes,
    onmovestart,
    onmove,
    onmoveend,
    oninsert,
    ondelete,
    oncusp,
    onnudge,
    onpivot,
    onescape,
  }: Props = $props()

  let viewport: HTMLDivElement
  let canvas: HTMLCanvasElement
  let vw = $state(0)
  let vh = $state(0)
  let zoom = $state(1)
  let tx = $state(0)
  let ty = $state(0)
  let fitted = false

  const w = $derived(analysis.width)
  const h = $derived(analysis.height)

  // Draw each finished render into the canvas, stretched to the scene size.
  $effect(() => {
    if (!rendered || !canvas) return
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, w, h)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(rendered.image, 0, 0, w, h)
  })

  // Fit the first time a scene with a size appears, and whenever the size changes.
  let lastSize = ''
  $effect(() => {
    const size = `${w}x${h}`
    if (w > 0 && h > 0 && vw > 0 && (size !== lastSize || !fitted)) {
      lastSize = memory.size = size
      fitted = true
      fit()
    }
  })

  /** Picks up where an earlier view of this area left off. */
  function restore() {
    if (memory.zoom === undefined || memory.size === undefined) return
    zoom = memory.zoom
    tx = memory.tx ?? 0
    ty = memory.ty ?? 0
    lastSize = memory.size
    fitted = true
  }
  restore()

  $effect(() => {
    memory.zoom = zoom
    memory.tx = tx
    memory.ty = ty
  })

  export function fit() {
    if (!w || !h || !vw || !vh) return
    const pad = 32
    zoom = Math.max(0.02, Math.min((vw - pad * 2) / w, (vh - pad * 2) / h))
    tx = (vw - w * zoom) / 2
    ty = (vh - h * zoom) / 2
  }

  export function actualSize() {
    zoomAt(vw / 2, vh / 2, 1 / zoom)
  }

  function zoomAt(sx: number, sy: number, factor: number) {
    const z = Math.min(64, Math.max(0.02, zoom * factor))
    const f = z / zoom
    tx = sx - (sx - tx) * f
    ty = sy - (sy - ty) * f
    zoom = z
  }

  export function zoomBy(factor: number) {
    zoomAt(vw / 2, vh / 2, factor)
  }

  export function getZoom() {
    return zoom
  }

  export function center() {
    return toScene(vw / 2, vh / 2)
  }

  function local(e: { clientX: number; clientY: number }) {
    const r = viewport.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  function toScene(sx: number, sy: number) {
    return { x: (sx - tx) / zoom, y: (sy - ty) / zoom }
  }

  const sx = (x: number) => tx + x * zoom
  const sy = (y: number) => ty + y * zoom

  function d(path: PathInfo) {
    return path.curves
      .map((c, i) => {
        const head = i === 0 ? `M${sx(c[0])} ${sy(c[1])}` : ''
        return `${head}C${sx(c[2])} ${sy(c[3])} ${sx(c[4])} ${sy(c[5])} ${sx(c[6])} ${sy(c[7])}`
      })
      .join('')
  }

  function segD(c: number[]) {
    return `M${sx(c[0])} ${sy(c[1])}C${sx(c[2])} ${sy(c[3])} ${sx(c[4])} ${sy(c[5])} ${sx(c[6])} ${sy(c[7])}`
  }

  function circle(x: number, y: number, r: number) {
    return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`
  }

  function diamond(x: number, y: number, r: number) {
    return `M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z`
  }

  const selected = $derived(
    [...paths].filter((i) => i < analysis.paths.length).map((i) => ({ p: analysis.paths[i], i })),
  )

  /** Every node of the selected paths. */
  function allNodes(): NodeKey[] {
    return selected.flatMap(({ p, i }) => p.points.map((_, j) => nodeKey(i, j)))
  }

  // --- Gradients: a line from where each one starts, out to its last stop, with a tick at every stop.

  const TICK = 5
  const STUB = 14

  function gradientD(p: PathInfo) {
    let out = ''
    for (const g of p.gradients) {
      if (!g.origin || !g.dir) continue
      const [ox, oy] = [sx(g.origin[0]), sy(g.origin[1])]
      const [dx, dy] = g.dir
      const stops = g.colors.flatMap((c) => c.d ?? [])
      const far = Math.max(0, ...stops) * zoom
      const len = Math.max(far, STUB)
      out += `M${ox} ${oy}L${ox + dx * len} ${oy + dy * len}`
      for (const d of stops) {
        const [cx, cy] = [ox + dx * d * zoom, oy + dy * d * zoom]
        out += `M${cx - dy * TICK} ${cy + dx * TICK}L${cx + dy * TICK} ${cy - dx * TICK}`
      }
    }
    return out
  }

  // --- Pointer handling

  type Gesture = { pointer: number } & (
    | { kind: 'pan'; x: number; y: number; tx: number; ty: number }
    | { kind: 'move'; start: Pt; moved: boolean; /** Node to keep alone if this was a click. */ click: NodeKey | null }
    | { kind: 'marquee'; a: Pt; b: Pt; mode: 'replace' | 'add' | 'remove'; base: Set<NodeKey>; moved: boolean }
  )
  let gesture = $state.raw<Gesture | null>(null)

  function onWheel(e: WheelEvent) {
    e.preventDefault()
    const p = local(e)
    if (e.ctrlKey || e.metaKey || !e.shiftKey) {
      // Pinch gestures arrive as ctrl+wheel with small deltas.
      const k = e.ctrlKey ? 0.01 : 0.0015
      zoomAt(p.x, p.y, Math.exp(-e.deltaY * k))
    } else {
      tx -= e.deltaX || e.deltaY
    }
  }

  type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

  /** Starts a gesture, routing the rest of it to the viewport even once the pointer leaves it. */
  function begin(e: PointerEvent, g: DistributiveOmit<Gesture, 'pointer'>) {
    gesture = { ...g, pointer: e.pointerId } as Gesture
    try {
      viewport.setPointerCapture(e.pointerId)
    } catch {
      // Capture can fail (e.g. the pointer is already gone); `onMove` still notices a missed release.
    }
  }

  /** Middle drags pan and right clicks place the pivot, wherever they land. True if handled. */
  function common(e: PointerEvent, at: Pt | null = null): boolean {
    // Keep the browser from starting a native drag or text selection, which would cancel the gesture.
    if (e.button === 0) e.preventDefault()
    endGesture()
    viewport.focus()
    if (e.button === 1) {
      e.preventDefault()
      e.stopPropagation()
      const p = local(e)
      begin(e, { kind: 'pan', x: p.x, y: p.y, tx, ty })
      return true
    }
    if (e.button === 2) {
      e.stopPropagation()
      const p = local(e)
      onpivot(at ?? toScene(p.x, p.y))
      return true
    }
    return e.button !== 0
  }

  function onBackgroundDown(e: PointerEvent) {
    if (common(e) || !showOverlay) return
    const p = local(e)
    const mode = e.altKey ? 'remove' : e.shiftKey ? 'add' : 'replace'
    begin(e, { kind: 'marquee', a: p, b: p, mode, base: nodes, moved: false })
  }

  /** The last press on a path, to tell a double-click (pointer capture keeps `dblclick` off the path). */
  let lastPress: { time: number; x: number; y: number; path: number } | null = null
  const DOUBLE_MS = 400

  function onCurveDown(e: PointerEvent, pi: number, seg: number) {
    if (common(e)) return
    e.stopPropagation()
    const p = local(e)
    const prev = lastPress
    lastPress = { time: e.timeStamp, x: p.x, y: p.y, path: pi }
    if (prev && prev.path === pi && e.timeStamp - prev.time < DOUBLE_MS && Math.hypot(p.x - prev.x, p.y - prev.y) < 5) {
      lastPress = null
      const s = toScene(p.x, p.y)
      oninsert(pi, segmentStarts(analysis.paths[pi])[seg] ?? seg, s.x, s.y)
      return
    }
    if (!e.shiftKey) onnodes(new Set())
    onmovestart(allNodes())
    begin(e, { kind: 'move', start: scenePoint(e), moved: false, click: null })
  }

  function onHandleDown(e: PointerEvent, pi: number, j: number) {
    const pt = analysis.paths[pi].points[j]
    if (common(e, { x: pt.x, y: pt.y })) return
    e.stopPropagation()
    const key = nodeKey(pi, j)
    if (e.shiftKey) {
      const next = new Set(nodes)
      if (!next.delete(key)) next.add(key)
      onnodes(next)
      return
    }
    const already = nodes.has(key)
    const sel = already ? nodes : new Set([key])
    if (!already) onnodes(sel)
    onmovestart([...sel])
    begin(e, { kind: 'move', start: scenePoint(e), moved: false, click: already && nodes.size > 1 ? key : null })
  }

  function scenePoint(e: { clientX: number; clientY: number }) {
    const p = local(e)
    return toScene(p.x, p.y)
  }

  function inRect(a: Pt, b: Pt): NodeKey[] {
    const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)]
    const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)]
    return selected.flatMap(({ p, i }) =>
      p.points.flatMap((pt, j) => {
        const [x, y] = [sx(pt.x), sy(pt.y)]
        return x >= x0 && x <= x1 && y >= y0 && y <= y1 ? [nodeKey(i, j)] : []
      }),
    )
  }

  function onMove(e: PointerEvent) {
    const g = gesture
    if (!g || e.pointerId !== g.pointer) return
    // No button held: the release happened somewhere we didn't hear about it.
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      endGesture()
      return
    }
    const p = local(e)
    if (g.kind === 'pan') {
      tx = g.tx + p.x - g.x
      ty = g.ty + p.y - g.y
    } else if (g.kind === 'move') {
      const s = toScene(p.x, p.y)
      const [dx, dy] = [s.x - g.start.x, s.y - g.start.y]
      if (!g.moved && Math.hypot(dx, dy) * zoom < 3) return
      g.moved = true
      const decimals = e.shiftKey || zoom >= 4 ? 1 : 0
      onmove(dx, dy, decimals)
    } else {
      const moved = g.moved || Math.abs(p.x - g.a.x) + Math.abs(p.y - g.a.y) > 3
      gesture = { ...g, b: p, moved }
      if (!moved) return
      const hit = inRect(g.a, p)
      const next = new Set(g.mode === 'replace' ? [] : g.base)
      for (const k of hit) g.mode === 'remove' ? next.delete(k) : next.add(k)
      onnodes(next)
    }
  }

  function onUp(e: PointerEvent) {
    const g = gesture
    if (!g || e.pointerId !== g.pointer) return
    endGesture()
    if (g.kind === 'move' && !g.moved && g.click) onnodes(new Set([g.click]))
    else if (g.kind === 'marquee' && !g.moved && g.mode === 'replace') onnodes(new Set())
  }

  /** Finishes the current gesture, if any; safe to call more than once. */
  function endGesture() {
    const g = gesture
    if (!g) return
    gesture = null
    if (g.kind === 'move') onmoveend()
    try {
      if (viewport.hasPointerCapture(g.pointer)) viewport.releasePointerCapture(g.pointer)
    } catch {
      // The pointer may already be gone.
    }
  }

  function onLostCapture(e: PointerEvent) {
    if (gesture && e.pointerId === gesture.pointer) endGesture()
  }

  function onKey(e: KeyboardEvent) {
    const step = e.shiftKey ? 10 : 1
    const dirs: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }
    if (dirs[e.key] && paths.size) {
      e.preventDefault()
      onnudge(...dirs[e.key])
      return
    }
    if (nodes.size && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault()
      ondelete([...nodes])
      return
    }
    if (nodes.size && (e.key === 'c' || e.key === 'C') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      oncusp([...nodes])
      return
    }
    if (e.key === 'Escape') onescape()
  }

  const marquee = $derived(gesture?.kind === 'marquee' && gesture.moved ? gesture : null)

  onMount(() => {
    const ro = new ResizeObserver(([entry]) => {
      vw = entry.contentRect.width
      vh = entry.contentRect.height
    })
    ro.observe(viewport)
    viewport.addEventListener('wheel', onWheel, { passive: false })
    // Switching windows mid-drag can swallow the release.
    window.addEventListener('blur', endGesture)
    return () => {
      ro.disconnect()
      viewport.removeEventListener('wheel', onWheel)
      window.removeEventListener('blur', endGesture)
      endGesture()
    }
  })
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="viewport"
  class:panning={gesture?.kind === 'pan'}
  bind:this={viewport}
  tabindex="0"
  role="application"
  aria-label="Scene preview"
  onpointerdown={onBackgroundDown}
  onpointermove={onMove}
  onpointerup={onUp}
  onpointercancel={onUp}
  onlostpointercapture={onLostCapture}
  onkeydown={onKey}
  oncontextmenu={(e) => e.preventDefault()}
  onauxclick={(e) => e.preventDefault()}
>
  <div
    class="stage"
    class:stale
    class:pixelated={zoom >= 3}
    style:width="{w}px"
    style:height="{h}px"
    style:transform="translate({tx}px, {ty}px) scale({zoom})"
    style:--checker="{Math.max(4, 12 / zoom)}px"
  >
    <canvas bind:this={canvas}></canvas>
  </div>

  {#if showOverlay}
    <svg class="overlay" width={vw} height={vh}>
      <rect class="frame" x={sx(0)} y={sy(0)} width={w * zoom} height={h * zoom} />
      {#each selected as { p, i } (i)}
        {@const gd = gradientD(p)}
        <g class="path role-{p.role}">
          {#if gd}
            <path class="gradient-shadow" d={gd} />
            <path class="gradient" d={gd} />
          {/if}
          <path class="curve-shadow" d={d(p)} />
          <path class="curve" d={d(p)} />
          {#each p.curves as c, s}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <path
              class="hit"
              d={segD(c)}
              onpointerdown={(e) => onCurveDown(e, i, s)}
            >
              <title>{p.id ? `${p.id}: ` : ''}drag to move, double-click to add a node</title>
            </path>
          {/each}
        </g>
      {/each}
      {#each selected as { p, i } (i)}
        {#each p.points as pt, j}
          {@const r = 5}
          <!-- Cusps are diamonds; smooth nodes are circles. -->
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <path
            class="handle role-{p.role}"
            class:selected={nodes.has(nodeKey(i, j))}
            class:first={j === 0}
            d={pt.cusp ? diamond(sx(pt.x), sy(pt.y), r * 1.3) : circle(sx(pt.x), sy(pt.y), r)}
            onpointerdown={(e) => onHandleDown(e, i, j)}
          >
            <title
              >{p.id ? `${p.id} · ` : ''}node {j + 1}: {pt.x}, {pt.y}{pt.cusp ? ' · cusp' : ''} (Delete removes, C toggles cusp)</title
            >
          </path>
        {/each}
      {/each}
      <g class="pivot">
        <circle cx={sx(pivot.x)} cy={sy(pivot.y)} r="6" />
        <path
          d="M{sx(pivot.x) - 11} {sy(pivot.y)}h22M{sx(pivot.x)} {sy(pivot.y) - 11}v22"
        />
        <title>Transformation centre: {Math.round(pivot.x * 10) / 10}, {Math.round(pivot.y * 10) / 10}</title>
      </g>
      {#if marquee}
        <rect
          class="marquee mode-{marquee.mode}"
          x={Math.min(marquee.a.x, marquee.b.x)}
          y={Math.min(marquee.a.y, marquee.b.y)}
          width={Math.abs(marquee.b.x - marquee.a.x)}
          height={Math.abs(marquee.b.y - marquee.a.y)}
        />
      {/if}
    </svg>
  {/if}

  <div class="hud">
    {#if paths.size}<span>{paths.size} path{paths.size === 1 ? '' : 's'}{nodes.size ? ` · ${nodes.size} node${nodes.size === 1 ? '' : 's'}` : ''}</span>{/if}
    <span>{Math.round(zoom * 100)}%</span>
    {#if rendered}<span title="Render time">{rendered.ms.toFixed(0)} ms{rendered.scale < 1 ? ` @ ${Math.round(rendered.scale * 100)}%` : ''}</span>{/if}
  </div>
</div>

<style>
  .viewport {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--canvas-bg);
    cursor: crosshair;
    outline: none;
    touch-action: none;
    user-select: none;
  }
  .viewport.panning,
  .viewport.panning * {
    cursor: grabbing !important;
  }
  .viewport:focus-visible {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  .stage {
    position: absolute;
    left: 0;
    top: 0;
    transform-origin: 0 0;
    background-color: #fff;
    background-image:
      linear-gradient(45deg, #d8d8d8 25%, transparent 25%),
      linear-gradient(-45deg, #d8d8d8 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #d8d8d8 75%),
      linear-gradient(-45deg, transparent 75%, #d8d8d8 75%);
    background-size: calc(var(--checker) * 2) calc(var(--checker) * 2);
    background-position:
      0 0,
      0 var(--checker),
      var(--checker) calc(var(--checker) * -1),
      calc(var(--checker) * -1) 0;
    box-shadow: 0 4px 24px rgb(0 0 0 / 0.35);
    transition: filter 0.2s, opacity 0.2s;
  }
  .stage.stale {
    filter: grayscale(0.8);
    opacity: 0.45;
  }
  .stage.pixelated canvas {
    image-rendering: pixelated;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
  .overlay {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .frame {
    fill: none;
    stroke: rgb(255 255 255 / 0.15);
    stroke-width: 1;
  }
  .curve,
  .curve-shadow {
    fill: none;
  }
  .curve-shadow {
    stroke: rgb(0 0 0 / 0.45);
    stroke-width: 4.5;
  }
  .curve {
    stroke: var(--c);
    stroke-width: 2;
  }
  .gradient,
  .gradient-shadow {
    fill: none;
    stroke-linecap: round;
  }
  .gradient-shadow {
    stroke: rgb(0 0 0 / 0.4);
    stroke-width: 3;
  }
  .gradient {
    stroke: var(--c);
    stroke-width: 1;
    opacity: 0.8;
  }
  .path {
    --c: var(--role-draw);
  }
  .path.role-mask {
    --c: var(--role-mask);
  }
  .path.role-mask .curve {
    stroke-dasharray: 6 4;
  }
  .path.role-defs {
    --c: var(--role-defs);
  }
  .path.role-defs .curve {
    stroke-dasharray: 2 4;
  }
  .hit {
    fill: none;
    stroke: transparent;
    stroke-width: 12;
    pointer-events: stroke;
    cursor: move;
  }
  .handle {
    --c: var(--role-draw);
    fill: var(--handle-fill);
    stroke: var(--c);
    stroke-width: 2;
    pointer-events: all;
    cursor: move;
  }
  .handle.role-mask {
    --c: var(--role-mask);
  }
  .handle.role-defs {
    --c: var(--role-defs);
  }
  .handle.first {
    stroke-width: 3;
  }
  .handle.selected {
    fill: var(--c);
    stroke: #fff;
  }
  .handle:hover {
    stroke: #fff;
  }
  .pivot {
    fill: none;
    stroke: #fff;
    stroke-width: 1.25;
    filter: drop-shadow(0 0 1.5px rgb(0 0 0 / 0.9));
  }
  .marquee {
    fill: rgb(92 200 255 / 0.08);
    stroke: var(--accent);
    stroke-width: 1;
    stroke-dasharray: 4 3;
  }
  .marquee.mode-remove {
    fill: rgb(255 107 107 / 0.08);
    stroke: var(--error);
  }
  .hud {
    position: absolute;
    right: 10px;
    bottom: 10px;
    display: flex;
    gap: 6px;
    font: 11px var(--mono);
    pointer-events: none;
  }
  .hud span {
    background: rgb(0 0 0 / 0.55);
    color: #ddd;
    padding: 3px 7px;
    border-radius: 4px;
  }
</style>
