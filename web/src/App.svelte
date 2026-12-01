<script lang="ts">
  import { onMount } from 'svelte'
  import { listen } from '@tauri-apps/api/event'
  import { getCurrentWindow } from '@tauri-apps/api/window'
  import { getCurrentWebview } from '@tauri-apps/api/webview'
  import { message, open, save } from '@tauri-apps/plugin-dialog'
  import Area from './lib/Area.svelte'
  import Editor from './lib/Editor.svelte'
  import type { EditorMemory } from './lib/Editor.svelte'
  import Layout from './lib/Layout.svelte'
  import Preview from './lib/Preview.svelte'
  import type { PreviewMemory } from './lib/Preview.svelte'
  import Problems from './lib/Problems.svelte'
  import Elements from './lib/Elements.svelte'
  import Gradients from './lib/Gradients.svelte'
  import ColorPicker from './lib/ColorPicker.svelte'
  import EasingEditor from './lib/EasingEditor.svelte'
  import type { Lch, Lcha } from './lib/color'
  import * as backend from './lib/backend'
  import { installMenu } from './lib/menu'
  import type { AppMenu } from './lib/menu'
  import { baseName, dirName } from './lib/backend'
  import { Renderer } from './lib/renderer'
  import type { Rendered } from './lib/renderer'
  import {
    decimalsIn,
    deletePoint,
    gradientLinks,
    insertPoint,
    layoutChanges,
    moveGradient,
    movePoint,
    moveStops,
    newPath,
    pathAt,
    setEase,
    setStopColor,
    toggleCusp,
  } from './lib/edits'
  import type { Change } from './lib/edits'
  import { gradientEaseKey, nodeKey, parseEaseKey, parseNodeKey, parseStopKey, stopEaseKey, stopKey } from './lib/keys'
  import type { EaseKey, NodeKey, StopKey } from './lib/keys'
  import { SceneDoc } from './lib/doc'
  import { closeArea, defaultLayout, mergeArea, mergeSides, parseLayout, resizeSplit, setView, splitArea } from './lib/layout'
  import type { AreaNode, Dir, LayoutNode, Side, ViewKind } from './lib/layout'
  import type { Analysis, EaseSite, GradientInfo, PointInfo, StopColor } from './lib/types'

  // --- Examples and new scenes

  const examples = Object.fromEntries(
    Object.entries(
      import.meta.glob<string>('../../examples/*.kdl', { query: '?raw', import: 'default', eager: true }),
    ).map(([path, src]) => [path.split('/').pop()!, src]),
  )

  const BLANK = `image width=800 height=600

// Background: a closed loop, light inside, dark outside.
loop {
    node 100 100
    node 700 100
    node 700 500
    node 100 500
    gradient 1 {
        stop 0 0.3 0.05 260
        stop 400 0.15 0.03 280
    }
    gradient 3 {
        stop 0 0.85 0.04 80
        stop 300 0.95 0.01 80
    }
}
`

  const EMPTY: Analysis = { ok: false, width: 0, height: 0, diagnostics: [], paths: [], elements: [] }

  // --- Stored between sessions

  const DRAFT_KEY = 'szeel-editor:draft'
  const LAYOUT_KEY = 'szeel-editor:layout'
  const RECENT_KEY = 'szeel-editor:recent'
  const MAX_RECENT = 10
  const COLORS_KEY = 'szeel-editor:colors'
  const MAX_COLORS = 20

  /** The text being edited, kept so a crash or a forced close loses nothing. */
  interface Draft {
    text: string
    path: string | null
    name: string
  }

  function stored<T>(key: string): T | null {
    try {
      return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null
    } catch {
      return null
    }
  }

  function store(key: string, value: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      /* storage unavailable */
    }
  }

  // --- State

  let text = $state('')
  /** The file being edited; null for a scene never saved. */
  let filePath = $state<string | null>(null)
  /** Name shown for a scene never saved. */
  let untitledName = $state('untitled.kdl')
  /** The text as last loaded or saved; null if it differs from everything on disk. */
  let savedText = $state<string | null>('')
  let analysis = $state<Analysis>(EMPTY)
  let rendered = $state<Rendered | null>(null)
  /** Paths selected for editing, by index in `analysis.paths`. */
  let selPaths = $state.raw(new Set<number>())
  /** Selected nodes of the selected paths, as `nodeKey`s. */
  let selNodes = $state.raw(new Set<NodeKey>())
  /** Selected stops of the gradient path, as `stopKey`s. */
  let selStops = $state.raw(new Set<StopKey>())
  /** Selected easings of the gradient path, as `gradientEaseKey`s and `stopEaseKey`s. */
  let selEases = $state.raw(new Set<EaseKey>())
  /** Where the user put the transformation centre; null for the image centre. */
  let pivotAt = $state<{ x: number; y: number } | null>(null)
  let showOverlay = $state(true)
  let exportScale = $state(1)
  let toast = $state<string | null>(null)
  let layout = $state.raw<LayoutNode>(parseLayout(stored(LAYOUT_KEY)) ?? defaultLayout())
  let recent = $state<string[]>(stored<string[]>(RECENT_KEY)?.filter((p) => typeof p === 'string') ?? [])
  /** Colours picked lately, newest first, without alpha. */
  let recentColors = $state.raw<Lch[]>(
    (stored<unknown[]>(COLORS_KEY) ?? []).filter(
      (c): c is Lch => Array.isArray(c) && c.length === 3 && c.every((v) => typeof v === 'number' && Number.isFinite(v)),
    ),
  )

  const doc = new SceneDoc({
    change: onTextChange,
    cursor: onCursor,
    history: (u, r) => ((canUndo = u), (canRedo = r)),
  })
  const renderer = new Renderer()

  const fileName = $derived(filePath ? baseName(filePath) : untitledName)
  const dirty = $derived(savedText !== text)
  const pivot = $derived(pivotAt ?? { x: analysis.width / 2, y: analysis.height / 2 })
  /** The path the gradient panel shows: the first selected one. */
  const gradientPath = $derived.by(() => {
    const i = Math.min(...[...selPaths].filter((i) => i < analysis.paths.length))
    return Number.isFinite(i) ? i : -1
  })
  /** The selected stops, in file order. */
  const selectedColors = $derived.by(() => {
    const gs = analysis.paths[gradientPath]?.gradients ?? []
    return [...selStops]
      .map(parseStopKey)
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
      .flatMap(([g, st]) => gs[g]?.colors[st] ?? [])
  })
  /** The colour the colour picker shows: the first selected stop's. */
  const pickerColor = $derived(selectedColors.find((c) => c.lcha)?.lcha ?? null)

  /** A selected easing: where it is written, and what it eases between. */
  interface EaseTarget {
    site: EaseSite
    label: string
    from: Lcha | null
    to: Lcha | null
  }

  /** The selected easings, in file order: between gradients, then between stops. */
  const selectedEases = $derived.by((): EaseTarget[] => {
    const path = analysis.paths[gradientPath]
    if (!path) return []
    const links = gradientLinks(path)
    const fmtT = (t: number) => String(Number(t.toFixed(4)))
    return [...selEases]
      .map(parseEaseKey)
      .sort((a, b) => a[0] - b[0] || (a[1] ?? -1) - (b[1] ?? -1))
      .flatMap(([gi, si]): EaseTarget[] => {
        const g = path.gradients[gi]
        if (!g) return []
        if (si === null) {
          const next = path.gradients[links.find((l) => l.g === gi)?.next ?? -1]
          return [{ site: g, label: `Gradient ${fmtT(g.t)} → ${next ? fmtT(next.t) : '?'}`, from: null, to: null }]
        }
        const [c, d] = [g.colors[si], g.colors[si + 1]]
        if (!c || !d) return []
        return [{ site: c, label: `Gradient ${fmtT(g.t)}: stop ${si} → ${si + 1}`, from: c.lcha, to: d.lcha }]
      })
  })

  $effect(() => {
    getCurrentWindow().setTitle(`${dirty ? '• ' : ''}${fileName}${filePath ? ` — ${dirName(filePath)}` : ''} — szeel`)
  })

  // --- Analysis and rendering

  /** The text `analysis` describes. Its ranges index into this, not into `text`, until they match. */
  let analyzed = ''
  let analyzeSeq = 0
  let shownSeq = 0
  /** Source offset of a path name to select once the text is analysed (after adding a path). */
  let selectWhenAnalyzed: number | null = null

  /** Whether `analysis` describes the current text, so its ranges can be used to edit it. */
  const current = () => analyzed === text

  async function reanalyze(t: string) {
    const seq = ++analyzeSeq
    const a = await backend.analyze(t)
    // Show any result newer than the one shown, not just the latest request's:
    // while dragging, requests outpace replies and only-the-latest would never land.
    if (seq < shownSeq) return
    shownSeq = seq
    analysis = a
    analyzed = t
    keepValidSelection()
    requestRender()
    flushPendingMove()
  }

  /** The nodes being dragged, as they were when the drag started. */
  let dragging: Moving[] | null = null
  let lastFullMs = 0
  let fullTimer: ReturnType<typeof setTimeout> | undefined

  function show(r: Rendered | null) {
    if (!r) return
    rendered?.image.close()
    rendered = r
    if (r.scale === 1) lastFullMs = r.ms
  }

  /** A scale that renders in roughly interactive time. */
  function previewScale() {
    const px = analysis.width * analysis.height
    return px > 0 ? Math.min(1, Math.max(0.1, Math.sqrt(1_000_000 / px))) : 1
  }

  function requestRender() {
    if (!analysis.ok) return
    const src = analyzed
    clearTimeout(fullTimer)
    const scale = previewScale()
    if ((dragging || lastFullMs > 60) && scale < 1) {
      renderer.render(src, scale).then(show)
      if (!dragging) fullTimer = setTimeout(() => renderer.render(src, 1).then(show), 250)
    } else {
      renderer.render(src, 1).then(show)
    }
  }

  let draftTimer: ReturnType<typeof setTimeout> | undefined
  function onTextChange(t: string) {
    text = t
    reanalyze(t)
    clearTimeout(draftTimer)
    draftTimer = setTimeout(saveDraft, 400)
  }

  function saveDraft() {
    store(DRAFT_KEY, { text, path: filePath, name: fileName } satisfies Draft)
  }

  /** Drops selected paths and nodes the scene no longer has. */
  function keepValidSelection() {
    if (selectWhenAnalyzed !== null) {
      const i = analysis.paths.findIndex((p) => p.name[0] === selectWhenAnalyzed)
      selectWhenAnalyzed = null
      if (i >= 0) {
        selectPaths(new Set([i]))
        revealElement(i)
        return
      }
    }
    const n = analysis.paths.length
    const paths = [...selPaths].filter((i) => i < n)
    if (paths.length !== selPaths.size) selPaths = new Set(paths)
    const nodes = [...selNodes].filter((k) => {
      const [i, j] = parseNodeKey(k)
      return selPaths.has(i) && j < analysis.paths[i].points.length
    })
    if (nodes.length !== selNodes.size) selNodes = new Set(nodes)
    const gs = analysis.paths[gradientPath]?.gradients ?? []
    const stops = [...selStops].filter((k) => {
      const [g, st] = parseStopKey(k)
      return st < (gs[g]?.colors.length ?? 0)
    })
    if (stops.length !== selStops.size) selStops = new Set(stops)
    const links = analysis.paths[gradientPath] ? gradientLinks(analysis.paths[gradientPath]) : []
    const eases = [...selEases].filter((k) => {
      const [g, st] = parseEaseKey(k)
      return st === null ? links.some((l) => l.g === g) : st + 1 < (gs[g]?.colors.length ?? 0)
    })
    if (eases.length !== selEases.size) selEases = new Set(eases)
  }

  /** The user put the cursor somewhere in the code: select the path (and node) it is in. */
  function onCursor(pos: number) {
    if (dragging || !current()) return
    const pi = pathAt(analysis.paths, pos)
    if (pi < 0) return
    const j = analysis.paths[pi].points.findIndex((p) => pos >= p.node[0] && pos <= p.node[1])
    selPaths = new Set([pi])
    selNodes = new Set(j >= 0 ? [nodeKey(pi, j)] : [])
    const stops: StopKey[] = []
    const eases: EaseKey[] = []
    const inside = (r: [number, number] | null) => !!r && pos >= r[0] && pos <= r[1]
    analysis.paths[pi].gradients.forEach((g, gi) => {
      if (inside(g.er)) eases.push(gradientEaseKey(gi))
      g.colors.forEach((c, si) => {
        if (inside(c.node)) stops.push(stopKey(gi, si))
        if (inside(c.er) && si + 1 < g.colors.length) eases.push(stopEaseKey(gi, si))
      })
    })
    selStops = new Set(stops)
    selEases = new Set(eases)
    revealElement(pi)
  }

  function point(key: NodeKey): PointInfo | undefined {
    const [i, j] = parseNodeKey(key)
    return analysis.paths[i]?.points[j]
  }

  // --- Selection

  function selectPaths(paths: Set<number>) {
    const before = gradientPath
    selPaths = paths
    if (gradientPath !== before) {
      selStops = new Set()
      selEases = new Set()
    }
    selNodes = new Set([...selNodes].filter((k) => paths.has(parseNodeKey(k)[0])))
    if (!current() || paths.size !== 1) return
    const p = analysis.paths[[...paths][0]]
    if (p) doc.select(p.name[0], p.name[1])
  }

  function selectNodes(nodes: Set<NodeKey>) {
    selNodes = nodes
    if (!current() || nodes.size !== 1) return
    const p = point([...nodes][0])
    if (p) doc.select(p.nr[0], p.nr[1])
  }

  function selectStops(stops: Set<StopKey>, eases: Set<EaseKey>) {
    selStops = stops
    selEases = eases
    if (!current() || stops.size + eases.size !== 1) return
    const gs = analysis.paths[gradientPath]?.gradients ?? []
    if (stops.size) {
      const [g, st] = parseStopKey([...stops][0])
      const c = gs[g]?.colors[st]
      if (c) doc.select(c.node[0], c.node[1])
      return
    }
    // An easing: its `ease=…`, or where one would go.
    const [g, st] = parseEaseKey([...eases][0])
    const site = st === null ? gs[g] : gs[g]?.colors[st]
    if (site) doc.select(site.er?.[0] ?? site.ea, site.er?.[1] ?? site.ea)
  }

  // --- Gradient interactions

  /** A gradient holding selected stops, with the decimals its `t` and its stops' distances are written with. */
  interface MovingGradient {
    g: GradientInfo
    dec: number
    /** The selected stops, by index, with their decimals. */
    stops: Map<number, number>
  }

  /** The gradients and stops being dragged, as they were when the drag started. */
  let draggingGradients: MovingGradient[] | null = null

  /** The gradients holding a selected stop. */
  function movingGradients(): MovingGradient[] {
    const path = analysis.paths[gradientPath]
    if (!path) return []
    const byGradient = new Map<number, number[]>()
    for (const k of selStops) {
      const [gi, si] = parseStopKey(k)
      byGradient.set(gi, [...(byGradient.get(gi) ?? []), si])
    }
    return [...byGradient].flatMap(([gi, sis]) => {
      const g = path.gradients[gi]
      if (!g) return []
      const stops = new Map<number, number>()
      for (const si of sis) {
        const c = g.colors[si]
        if (c?.d !== null && c?.args[0]) stops.set(si, decimalsIn(text, c.args[0]))
      }
      return [{ g, dec: Math.max(2, decimalsIn(text, g.tr)), stops }]
    })
  }

  /** Changes moving gradients `dt` along `t` and their selected stops `dd` further out, rounded to `decimals`. */
  function gradientChanges(gs: MovingGradient[], dt: number, dd: number, decimals: number): Change[] {
    const path = analysis.paths[gradientPath]
    const k = 10 ** decimals
    const rd = Math.round(dd * k) / k
    return gs.flatMap(({ g, dec, stops }) => {
      const changes: Change[] = []
      if (dt) changes.push(moveGradient(path, g, g.t + dt, dec))
      if (rd && stops.size) {
        const moves = new Map([...stops.keys()].map((si) => [si, g.colors[si].d! + rd]))
        changes.push(...moveStops(g, moves, (si) => Math.max(decimals, stops.get(si) ?? 0)))
      }
      return changes
    })
  }

  function onGradientMoveStart() {
    if (!current()) return
    draggingGradients = movingGradients()
    if (!draggingGradients.length) return (draggingGradients = null)
    dragging = [] // Renders at preview scale meanwhile, and keeps the cursor from changing the selection.
    doc.beginTransient()
  }

  function onGradientMove(dt: number, dd: number, decimals: number) {
    if (draggingGradients) doc.transient(gradientChanges(draggingGradients, dt, dd, decimals))
  }

  function onGradientMoveEnd() {
    if (!draggingGradients) return
    draggingGradients = null
    onMoveEnd()
  }

  function onGradientNudge(dt: number, dd: number) {
    if (!current()) return
    const changes = gradientChanges(movingGradients(), dt, dd, 0)
    if (changes.length) doc.apply(changes)
  }

  // --- Stop colours

  /** The stops whose colour is being dragged, as they were when the drag started. */
  let coloring: StopColor[] | null = null
  /** The colour last set by the drag, to remember when it ends. */
  let coloredLch: Lch | null = null

  function colorChanges(stops: StopColor[], lch: Lch | null, a: number | null): Change[] {
    return stops.flatMap((c) => setStopColor(c, lch, a))
  }

  function rememberColor(lch: Lch) {
    const key = (c: Lch) => `${c[0].toFixed(3)} ${c[1].toFixed(3)} ${c[2].toFixed(1)}`
    const k = key(lch)
    recentColors = [lch, ...recentColors.filter((c) => key(c) !== k)].slice(0, MAX_COLORS)
    store(COLORS_KEY, recentColors)
  }

  function onColorStart() {
    if (!current() || !selectedColors.length) return
    coloring = selectedColors
    coloredLch = null
    dragging = [] // As for a drag of nodes: preview-scale renders, and the cursor leaves the selection alone.
    doc.beginTransient()
  }

  function onColorChange(lch: Lch | null, a: number | null) {
    if (!coloring) return
    if (lch) coloredLch = lch
    doc.transient(colorChanges(coloring, lch, a))
  }

  function onColorEnd() {
    if (!coloring) return
    coloring = null
    onMoveEnd()
    if (coloredLch) rememberColor(coloredLch)
  }

  function onColorSet(lch: Lch | null, a: number | null) {
    if (!current()) return
    const changes = colorChanges(selectedColors, lch, a)
    if (changes.length) doc.apply(changes)
    if (lch) rememberColor(lch)
  }

  // --- Easings

  /** The easings being dragged, and the text their ranges index into. */
  let easing: { sites: EaseSite[]; text: string } | null = null

  function easeChanges(sites: EaseSite[], src: string, value: string | null): Change[] {
    return sites.flatMap((s) => setEase(src, s, value) ?? [])
  }

  function onEaseStart() {
    if (!current() || !selectedEases.length) return
    easing = { sites: selectedEases.map((e) => e.site), text }
    dragging = [] // As for a drag of nodes: preview-scale renders, and the cursor leaves the selection alone.
    doc.beginTransient()
  }

  function onEaseChange(value: string) {
    if (easing) doc.transient(easeChanges(easing.sites, easing.text, value))
  }

  function onEaseEnd() {
    if (!easing) return
    easing = null
    onMoveEnd()
  }

  function onEaseSet(value: string | null) {
    if (!current()) return
    const changes = easeChanges(selectedEases.map((e) => e.site), text, value)
    if (changes.length) doc.apply(changes)
  }

  function onEscape() {
    if (selNodes.size) selNodes = new Set()
    else selPaths = new Set()
  }

  // --- Preview interactions

  /** A node to move, with the decimals its coordinates are written with. */
  interface Moving {
    p: PointInfo
    dec: number
  }

  function moving(keys: NodeKey[]): Moving[] {
    return keys.flatMap((k) => {
      const p = point(k)
      return p ? [{ p, dec: Math.max(decimalsIn(text, p.xr), decimalsIn(text, p.yr)) }] : []
    })
  }

  /** Changes moving nodes by (dx, dy) rounded to `decimals`, each keeping the decimals it has. */
  function moveBy(nodes: Moving[], dx: number, dy: number, decimals: number): Change[] {
    const k = 10 ** decimals
    const [rx, ry] = [Math.round(dx * k) / k, Math.round(dy * k) / k]
    return nodes.flatMap(({ p, dec }) => movePoint(p, p.x + rx, p.y + ry, Math.max(decimals, dec)))
  }

  /**
   * A move that began while the analysis lagged behind the text (e.g. just after
   * another drag or an edit). Its ranges can't be trusted yet, so it starts once
   * the analysis catches up, replaying the latest move and the release if they came first.
   */
  let pendingMove: {
    keys: NodeKey[]
    move: [number, number, number] | null
    ended: boolean
  } | null = null

  function onMoveStart(keys: NodeKey[]) {
    dragging = null
    if (!keys.length) return
    if (!current()) {
      pendingMove = { keys, move: null, ended: false }
      return
    }
    pendingMove = null
    dragging = moving(keys)
    doc.beginTransient()
  }

  function flushPendingMove() {
    if (!pendingMove || !current()) return
    const p = pendingMove
    pendingMove = null
    onMoveStart(p.keys)
    if (p.move) onMove(...p.move)
    if (p.ended) onMoveEnd()
  }

  function onMove(dx: number, dy: number, decimals: number) {
    if (pendingMove) {
      pendingMove.move = [dx, dy, decimals]
      return
    }
    if (!dragging) return
    doc.transient(moveBy(dragging, dx, dy, decimals))
  }

  function onMoveEnd() {
    if (pendingMove) {
      pendingMove.ended = true
      return
    }
    if (!dragging) return
    doc.commitTransient()
    dragging = null
    clearTimeout(fullTimer)
    if (analysis.ok) renderer.render(text, 1).then(show)
  }

  function onNudge(dx: number, dy: number) {
    if (!current()) return
    const keys = selNodes.size ? [...selNodes] : [...selPaths].flatMap((i) => analysis.paths[i]?.points.map((_, j) => nodeKey(i, j)) ?? [])
    const nodes = moving(keys)
    if (nodes.length) doc.apply(moveBy(nodes, dx, dy, 0))
  }

  function onInsert(pi: number, after: number, x: number, y: number) {
    if (!current()) return
    const change = insertPoint(text, analysis.paths[pi], after, Math.round(x), Math.round(y))
    const at = change.from + change.insert.indexOf('node')
    doc.apply([change])
    doc.select(at, at + 4)
    selNodes = new Set([nodeKey(pi, after + 1)])
  }

  function onDelete(keys: NodeKey[]) {
    if (!current()) return
    const byPath = new Map<number, number[]>()
    for (const k of keys) {
      const [i, j] = parseNodeKey(k)
      if (analysis.paths[i]?.points[j]) byPath.set(i, [...(byPath.get(i) ?? []), j])
    }
    const changes: Change[] = []
    let refused = false
    for (const [i, js] of byPath) {
      const path = analysis.paths[i]
      if (path.points.length - js.length < 2) refused = true
      else changes.push(...js.map((j) => deletePoint(text, path.points[j])))
    }
    if (refused) flash('A path needs at least 2 nodes')
    if (!changes.length) return
    doc.apply(changes)
    selNodes = new Set()
  }

  function onCusp(keys: NodeKey[]) {
    if (!current()) return
    const points = keys.map(point).filter((p): p is PointInfo => !!p)
    if (points.length) doc.apply(points.map(toggleCusp))
  }

  function addPath() {
    const c = activePreview()?.center() ?? { x: analysis.width / 2, y: analysis.height / 2 }
    const size = Math.min(analysis.width, analysis.height) || 400
    const change = newPath(text, Math.round(c.x), Math.round(c.y), size)
    const at = change.from + change.insert.indexOf('path')
    doc.apply([change])
    doc.select(at, at + 4)
    selectWhenAnalyzed = at
  }

  async function formatScene() {
    const src = text
    let formatted: string
    try {
      formatted = await backend.format(src)
    } catch (e) {
      return flash(`Cannot format: ${errorText(e)}`)
    }
    if (text !== src) return // Edited while formatting; the result is stale.
    if (formatted === src) return flash('Already formatted')
    doc.apply(layoutChanges(src, formatted) ?? [{ from: 0, to: src.length, insert: formatted }])
  }

  // --- Files

  const KDL_FILTER = [{ name: 'szeel scene', extensions: ['kdl'] }]

  function flash(msg: string) {
    toast = msg
    setTimeout(() => toast === msg && (toast = null), 2500)
  }

  function errorText(e: unknown) {
    return e instanceof Error ? e.message : String(e)
  }

  /**
   * Puts `t` in the editor as the scene at `path` (or an untitled one named
   * `name`). `saved` is the text on disk, if different from `t`. `fit`
   * fits the scene to the view.
   */
  function loadText(t: string, path: string | null, name = 'untitled.kdl', saved: string | null = t, fit = true) {
    filePath = path
    untitledName = name
    savedText = saved
    lastFullMs = 0
    selPaths = new Set()
    selNodes = new Set()
    pivotAt = null
    doc.load(t)
    if (fit) queueMicrotask(() => allPreviews().forEach((p) => p.fit()))
    backend.watch(path).catch((e) => flash(`Cannot watch ${baseName(path!)}: ${errorText(e)}`))
    if (path) remember(path)
    saveDraft()
  }

  function remember(path: string) {
    recent = [path, ...recent.filter((p) => p !== path)].slice(0, MAX_RECENT)
    store(RECENT_KEY, recent)
  }

  function forget(path: string) {
    recent = recent.filter((p) => p !== path)
    store(RECENT_KEY, recent)
  }

  /** Asks what to do with unsaved changes. True if it is fine to go on and drop the text. */
  async function settle(): Promise<boolean> {
    if (!dirty) return true
    const answer = await message(`Save the changes to ${fileName}?`, {
      title: 'Unsaved changes',
      kind: 'warning',
      buttons: { yes: 'Save', no: 'Discard', cancel: 'Cancel' },
    })
    if (answer === 'Save' || answer === 'Yes') return saveFile()
    return answer === 'Discard' || answer === 'No'
  }

  async function newScene() {
    if (await settle()) loadText(BLANK, null)
  }

  async function openExample(name: string) {
    if (await settle()) loadText(examples[name], null, name)
  }

  async function openPath(path: string) {
    if (path === filePath) return
    if (!(await settle())) return
    try {
      loadText(await backend.readText(path), path)
    } catch (e) {
      forget(path)
      flash(`Cannot open ${baseName(path)}: ${errorText(e)}`)
    }
  }

  async function openFile() {
    const path = await open({
      filters: KDL_FILTER,
      defaultPath: filePath ? dirName(filePath) : recent[0] ? dirName(recent[0]) : undefined,
    })
    if (path) openPath(path)
  }

  /** Saves to `path`, or to the open file. True if saved. */
  async function writeTo(path: string): Promise<boolean> {
    const snapshot = text
    try {
      await backend.writeText(path, snapshot)
    } catch (e) {
      flash(`Cannot save ${baseName(path)}: ${errorText(e)}`)
      return false
    }
    savedText = snapshot
    if (path !== filePath) {
      filePath = path
      backend.watch(path).catch(() => {})
    }
    remember(path)
    saveDraft()
    flash(`Saved ${baseName(path)}`)
    return true
  }

  async function saveFileAs(): Promise<boolean> {
    const path = await save({
      filters: KDL_FILTER,
      defaultPath: filePath ?? (recent[0] ? `${dirName(recent[0])}/${untitledName}` : untitledName),
    })
    return path ? writeTo(path) : false
  }

  function saveFile(): Promise<boolean> {
    return filePath ? writeTo(filePath) : saveFileAs()
  }

  async function exportPng() {
    if (!analysis.ok) return flash('Fix the errors first')
    const stem = fileName.replace(/\.kdl$/i, '') + (exportScale !== 1 ? `@${exportScale}x` : '')
    const path = await save({
      filters: [{ name: 'PNG image', extensions: ['png'] }],
      defaultPath: filePath ? `${dirName(filePath)}/${stem}.png` : `${stem}.png`,
    })
    if (!path) return
    flash(`Exporting ${baseName(path)}…`)
    try {
      await backend.exportPng(text, exportScale, path)
      flash(`Exported ${baseName(path)}`)
    } catch (e) {
      flash(`Cannot export: ${errorText(e)}`)
    }
  }

  // The open file changed on disk: take the new text if nothing here is unsaved, or ask.
  let changeTimer: ReturnType<typeof setTimeout> | undefined
  let asking = false

  function onFileChanged(path: string) {
    if (path !== filePath) return
    clearTimeout(changeTimer)
    changeTimer = setTimeout(() => reloadFromDisk(path), 150)
  }

  async function reloadFromDisk(path: string) {
    if (asking || path !== filePath) return
    let disk: string
    try {
      disk = await backend.readText(path)
    } catch {
      return // Mid-replace or deleted; a later event or the next save sorts it out.
    }
    if (disk === savedText || path !== filePath) return
    if (dirty && disk !== text) {
      asking = true
      const reload = await message(`${baseName(path)} was changed by another program. Reload it and lose your changes here?`, {
        title: 'File changed on disk',
        kind: 'warning',
        buttons: { ok: 'Reload', cancel: 'Keep mine' },
      })
      asking = false
      if (reload !== 'Reload' && reload !== 'Ok') {
        savedText = disk // Don't ask again about this version; saving overwrites it.
        return
      }
    }
    if (disk === text) {
      savedText = disk
      return
    }
    loadText(disk, path, undefined, disk, false)
    flash(`Reloaded ${baseName(path)}`)
  }

  /** Picks the scene to start with: the file on the command line, else the last session's draft. */
  async function start() {
    const arg = await backend.initialFile()
    if (arg) {
      try {
        return loadText(await backend.readText(arg), arg)
      } catch (e) {
        flash(`Cannot open ${baseName(arg)}: ${errorText(e)}`)
      }
    }
    const draft = stored<Draft>(DRAFT_KEY)
    if (draft && typeof draft.text === 'string') {
      if (draft.path) {
        try {
          return loadText(draft.text, draft.path, undefined, await backend.readText(draft.path))
        } catch {
          return loadText(draft.text, null, baseName(draft.path), null)
        }
      }
      const name = String(draft.name ?? 'untitled.kdl')
      // An untouched example or blank scene isn't unsaved work.
      const pristine = draft.text === examples[name] || draft.text === BLANK
      return loadText(draft.text, null, name, pristine ? draft.text : null)
    }
    loadText(examples['rainbow.kdl'] ?? BLANK, null, 'rainbow.kdl')
  }

  // --- Layout

  $effect(() => store(LAYOUT_KEY, layout))

  /** Mounted previews by area id. */
  const previews: Record<string, Preview | null> = {}
  /** Mounted element lists by area id. */
  const elementLists: Record<string, Elements | null> = {}
  /** Per area and view, where the view was, so it comes back there when its area is rebuilt. */
  const memories = new Map<string, EditorMemory & PreviewMemory>()
  /** The area of each kind used last, for commands that act on one view (zooming, adding a path). */
  const lastArea: Partial<Record<ViewKind, string>> = {}

  function memoryOf(id: string, view: ViewKind) {
    const key = `${id}:${view}`
    let m = memories.get(key)
    if (!m) memories.set(key, (m = {}))
    return m
  }

  function allPreviews() {
    return Object.values(previews).filter((p): p is Preview => !!p)
  }

  /** Shows path `i` in every element list, expanding what holds it. */
  function revealElement(i: number) {
    for (const list of Object.values(elementLists)) list?.reveal(i)
  }

  function activePreview(): Preview | undefined {
    const id = lastArea.preview
    return (id && previews[id]) || allPreviews()[0]
  }

  function splitHere(a: AreaNode, dir: Dir) {
    const { root, added } = splitArea(layout, a.id, dir)
    // The new area starts out looking where this one does.
    memories.set(`${added}:${a.view}`, { ...memoryOf(a.id, a.view) })
    layout = root
  }

  // --- Menu

  let menu = $state.raw<AppMenu>()
  const canExport = $derived(analysis.ok)
  let canUndo = $state(false)
  let canRedo = $state(false)

  $effect(() => {
    menu?.update({ recent, canExport, canUndo, canRedo, exportScale, showOverlay })
  })

  async function setUpMenu() {
    menu = await installMenu(
      {
        newScene,
        openFile,
        openRecent: openPath,
        openExample,
        saveFile,
        saveFileAs,
        exportPng,
        setExportScale: (s) => (exportScale = s),
        quit: () => getCurrentWindow().close(),
        undo: () => doc.undo(),
        redo: () => doc.redo(),
        formatScene,
        addPath,
        setOverlay: (on) => (showOverlay = on),
        zoomIn: () => activePreview()?.zoomBy(1.25),
        zoomOut: () => activePreview()?.zoomBy(1 / 1.25),
        fit: () => activePreview()?.fit(),
        actualSize: () => activePreview()?.actualSize(),
        resetLayout: () => (layout = defaultLayout()),
      },
      Object.keys(examples),
      (path) => `${baseName(path)} — ${dirName(path)}`,
    )
  }

  onMount(() => {
    const win = getCurrentWindow()
    const unlisten = [
      listen<string>('file-changed', (e) => onFileChanged(e.payload)),
      win.onCloseRequested(async (e) => {
        if (!(await settle())) e.preventDefault()
      }),
      getCurrentWebview().onDragDropEvent((e) => {
        if (e.payload.type !== 'drop') return
        const path = e.payload.paths.find((p) => /\.kdl$/i.test(p))
        if (path) openPath(path)
        else if (e.payload.paths.length) flash('Drop a .kdl file to open it')
      }),
    ]
    start()
    setUpMenu().catch((e) => flash(`Cannot set up the menu: ${errorText(e)}`))
    return () => unlisten.forEach((u) => u.then((f) => f()))
  })
</script>

{#snippet area(a: AreaNode)}
  <Area
    area={a}
    merges={mergeSides(layout, a.id)}
    canClose={layout.type === 'split'}
    onview={(v: ViewKind) => (layout = setView(layout, a.id, v))}
    onsplit={(dir: Dir) => splitHere(a, dir)}
    onmerge={(side: Side) => (layout = mergeArea(layout, a.id, side))}
    onclose={() => (layout = closeArea(layout, a.id))}
    onactivate={() => (lastArea[a.view] = a.id)}
  >
    {#if a.view === 'code'}
      <Editor {doc} diagnostics={analysis.diagnostics} memory={memoryOf(a.id, a.view)} />
    {:else if a.view === 'preview'}
      <Preview
        bind:this={previews[a.id]}
        memory={memoryOf(a.id, a.view)}
        {analysis}
        {rendered}
        stale={!analysis.ok}
        {showOverlay}
        paths={selPaths}
        nodes={selNodes}
        {pivot}
        onnodes={selectNodes}
        onmovestart={onMoveStart}
        onmove={onMove}
        onmoveend={onMoveEnd}
        oninsert={onInsert}
        ondelete={onDelete}
        oncusp={onCusp}
        onnudge={onNudge}
        onpivot={(p) => (pivotAt = p)}
        onescape={onEscape}
      />
    {:else if a.view === 'gradients'}
      <Gradients
        path={analysis.paths[gradientPath] ?? null}
        selected={selStops}
        eases={selEases}
        onselect={selectStops}
        onmovestart={onGradientMoveStart}
        onmove={onGradientMove}
        onmoveend={onGradientMoveEnd}
        onnudge={onGradientNudge}
        onclearease={() => onEaseSet(null)}
      />
    {:else if a.view === 'easing'}
      {@const first = selectedEases[0]}
      <EasingEditor
        value={first?.site.ease ?? null}
        notString={!!first && first.site.er !== null && first.site.ease === null}
        count={selectedEases.length}
        label={first?.label ?? ''}
        from={first?.from ?? null}
        to={first?.to ?? null}
        onstart={onEaseStart}
        onchange={onEaseChange}
        onend={onEaseEnd}
        onset={onEaseSet}
      />
    {:else if a.view === 'color'}
      <ColorPicker
        color={pickerColor}
        count={selectedColors.length}
        recent={recentColors}
        onstart={onColorStart}
        onchange={onColorChange}
        onend={onColorEnd}
        onset={onColorSet}
      />
    {:else if a.view === 'elements'}
      <Elements bind:this={elementLists[a.id]} elements={analysis.elements} selected={selPaths} onselect={selectPaths} />
    {:else}
      <Problems
        {analysis}
        onpick={(r) => {
          doc.select(r[0], r[1])
          doc.focus()
        }}
      />
    {/if}
  </Area>
{/snippet}

<main>
  <Layout node={layout} {area} onresize={(id, sizes) => (layout = resizeSplit(layout, id, sizes))} />
  {#if toast}<div class="toast">{toast}</div>{/if}
</main>

<style>
  main {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    padding: 4px;
    background: var(--bg);
  }
  .toast {
    position: absolute;
    left: 50%;
    bottom: 20px;
    transform: translateX(-50%);
    background: var(--panel-2);
    border: 1px solid var(--border);
    padding: 6px 12px;
    border-radius: 6px;
    font-size: 12px;
    pointer-events: none;
    z-index: 50;
  }
</style>
