<script lang="ts">
  import { tick } from 'svelte'
  import type { Snippet } from 'svelte'
  import { VIEWS } from './layout'
  import type { AreaNode, Dir, Side, ViewKind } from './layout'

  interface Props {
    area: AreaNode
    /** Sides with a neighbour this area can merge with. */
    merges: Side[]
    /** False for the only area left. */
    canClose: boolean
    onview: (view: ViewKind) => void
    onsplit: (dir: Dir) => void
    onmerge: (side: Side) => void
    onclose: () => void
    /** The user clicked or focused something in the area. */
    onactivate: () => void
    children: Snippet
  }
  let { area, merges, canClose, onview, onsplit, onmerge, onclose, onactivate, children }: Props = $props()

  const MERGES: { side: Side; label: string }[] = [
    { side: 'left', label: 'Merge with Left' },
    { side: 'right', label: 'Merge with Right' },
    { side: 'up', label: 'Merge with Above' },
    { side: 'down', label: 'Merge with Below' },
  ]

  const label = $derived(VIEWS.find((v) => v.kind === area.view)?.label ?? area.view)

  let open = $state(false)
  let left = $state(0)
  let top = $state(0)
  let button: HTMLButtonElement
  let menu = $state<HTMLDivElement>()

  function items() {
    return [...(menu?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)') ?? [])]
  }

  async function show() {
    const r = button.getBoundingClientRect()
    left = r.left
    top = r.bottom + 2
    open = true
    await tick()
    if (!menu) return
    // Keep the menu on screen.
    const m = menu.getBoundingClientRect()
    left = Math.max(4, Math.min(left, innerWidth - m.width - 4))
    if (top + m.height > innerHeight - 4) top = Math.max(4, r.top - m.height - 2)
    const current = menu.querySelector<HTMLButtonElement>('[aria-checked="true"]')
    ;(current ?? items()[0])?.focus()
  }

  function hide(refocus = false) {
    open = false
    if (refocus) button.focus()
  }

  function run(action: () => void) {
    hide()
    action()
  }

  function onMenuKey(e: KeyboardEvent) {
    const list = items()
    const i = list.indexOf(document.activeElement as HTMLButtonElement)
    const go = (j: number) => list[(j + list.length) % list.length]?.focus()
    if (e.key === 'Escape') hide(true)
    else if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
    else if (e.key === 'Tab') hide()
    else return
    e.preventDefault()
  }

  // Close on a click anywhere else, or when the window loses focus.
  $effect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => {
      const t = e.target as Node
      if (!menu?.contains(t) && !button.contains(t)) hide()
    }
    const blur = () => hide()
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', blur)
    window.addEventListener('resize', blur)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('resize', blur)
    }
  })
</script>

<section class="area" onpointerdowncapture={onactivate} onfocusincapture={onactivate}>
  <header>
    <button
      bind:this={button}
      class="view-button"
      class:open
      aria-haspopup="menu"
      aria-expanded={open}
      title="Change the view, or split or merge this area"
      onclick={() => (open ? hide() : show())}
      onkeydown={(e) => {
        if (e.key === 'ArrowDown' && !open) {
          e.preventDefault()
          show()
        }
      }}
    >
      <span>{label}</span>
      <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 2.5 4 5.5 7 2.5" /></svg>
    </button>
  </header>
  <div class="body">{@render children()}</div>
</section>

{#if open}
  <div class="menu" role="menu" tabindex="-1" bind:this={menu} style:left="{left}px" style:top="{top}px" onkeydown={onMenuKey}>
    <div class="heading">View</div>
    {#each VIEWS as v (v.kind)}
      <button role="menuitemradio" aria-checked={v.kind === area.view} onclick={() => run(() => onview(v.kind))}>
        <span class="check">{v.kind === area.view ? '✓' : ''}</span>{v.label}
      </button>
    {/each}
    <hr />
    <div class="heading">Area</div>
    <button role="menuitem" onclick={() => run(() => onsplit('row'))}><span class="check"></span>Split Left and Right</button>
    <button role="menuitem" onclick={() => run(() => onsplit('column'))}><span class="check"></span>Split Top and Bottom</button>
    {#each MERGES as m (m.side)}
      <button role="menuitem" disabled={!merges.includes(m.side)} onclick={() => run(() => onmerge(m.side))}>
        <span class="check"></span>{m.label}
      </button>
    {/each}
    <button role="menuitem" disabled={!canClose} onclick={() => run(onclose)}><span class="check"></span>Close Area</button>
  </div>
{/if}

<style>
  .area {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    border-radius: 5px;
    overflow: hidden;
    background: var(--panel);
  }
  header {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    height: 26px;
    padding: 0 4px;
    background: var(--panel-2);
    border-bottom: 1px solid var(--border);
  }
  .view-button {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px;
    border-color: transparent;
    background: none;
    font-weight: 500;
  }
  .view-button:hover,
  .view-button.open {
    background: var(--panel);
    border-color: var(--border);
  }
  .view-button svg {
    fill: none;
    stroke: var(--muted);
    stroke-width: 1.4;
  }
  .body {
    flex: 1;
    position: relative;
    min-width: 0;
    min-height: 0;
  }
  .menu {
    position: fixed;
    z-index: 100;
    min-width: 190px;
    padding: 4px;
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 6px;
    box-shadow: 0 8px 24px rgb(0 0 0 / 0.45);
    outline: none;
  }
  .heading {
    padding: 4px 8px 2px;
    font-size: 11px;
    color: var(--muted);
  }
  .menu button {
    display: flex;
    align-items: center;
    width: 100%;
    padding: 4px 8px;
    text-align: left;
    background: none;
    border: none;
    border-radius: 4px;
  }
  .menu button:hover:not(:disabled),
  .menu button:focus-visible {
    background: var(--selection);
    outline: none;
  }
  .check {
    width: 16px;
    flex: 0 0 auto;
    color: var(--accent);
  }
  hr {
    margin: 4px 0;
    border: none;
    border-top: 1px solid var(--border);
  }
</style>
