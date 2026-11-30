<script lang="ts">
  import type { Analysis } from './types'

  interface Props {
    analysis: Analysis
    /** A problem was clicked; `range` is where it is in the text. */
    onpick: (range: [number, number]) => void
  }
  let { analysis, onpick }: Props = $props()

  const errors = $derived(analysis.diagnostics.filter((d) => d.severity === 'error').length)
  const warnings = $derived(analysis.diagnostics.length - errors)
</script>

<div class="problems" class:has-errors={errors > 0}>
  <div class="summary">
    {#if analysis.diagnostics.length === 0}
      <span class="ok">✓ No problems</span>
      <span>{analysis.width}×{analysis.height} · {analysis.paths.length} paths</span>
    {:else}
      <span>{errors} error{errors === 1 ? '' : 's'}, {warnings} warning{warnings === 1 ? '' : 's'}</span>
    {/if}
  </div>
  {#if analysis.diagnostics.length}
    <ul>
      {#each analysis.diagnostics as d}
        <li>
          <button class="diag {d.severity}" onclick={() => onpick(d.range)}>
            <span class="sev">{d.severity}</span>
            <span class="msg">{d.message}{d.label ? ` — ${d.label}` : ''}</span>
            {#if d.help}<span class="help">{d.help}</span>{/if}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .problems {
    height: 100%;
    overflow: auto;
    background: var(--panel);
    font-size: 12px;
  }
  .summary {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px;
    color: var(--muted);
  }
  .has-errors .summary {
    color: var(--error);
  }
  .ok {
    color: var(--ok);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0 0 4px;
  }
  .diag {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 2px 8px;
    width: 100%;
    text-align: left;
    background: none;
    border: none;
    border-radius: 0;
    padding: 4px 10px;
    color: var(--text);
  }
  .diag:hover {
    background: var(--active-line);
  }
  .sev {
    font: 600 10px var(--mono);
    text-transform: uppercase;
    padding-top: 2px;
  }
  .diag.error .sev {
    color: var(--error);
  }
  .diag.warning .sev {
    color: var(--warning);
  }
  .help {
    grid-column: 2;
    color: var(--muted);
  }
</style>
