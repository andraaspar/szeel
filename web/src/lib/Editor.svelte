<script lang="ts">
  import { onMount } from 'svelte'
  import { EditorSelection, EditorState } from '@codemirror/state'
  import type { Extension } from '@codemirror/state'
  import {
    EditorView,
    drawSelection,
    highlightActiveLine,
    highlightActiveLineGutter,
    highlightSpecialChars,
    keymap,
    lineNumbers,
  } from '@codemirror/view'
  import { defaultKeymap, indentWithTab } from '@codemirror/commands'
  import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from '@codemirror/language'
  import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
  import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
  import { lintGutter, setDiagnostics } from '@codemirror/lint'
  import { kdlHighlight, kdlLanguage } from './kdl-lang'
  import { remote } from './doc'
  import type { SceneDoc } from './doc'
  import type { Diagnostic } from './types'

  /** Where the view was, so it comes back there when its area is rebuilt. */
  export interface EditorMemory {
    anchor?: number
    head?: number
    scrollTop?: number
  }

  interface Props {
    doc: SceneDoc
    diagnostics: Diagnostic[]
    memory: EditorMemory
  }
  let { doc, diagnostics, memory }: Props = $props()

  let host: HTMLDivElement
  let view: EditorView | undefined

  const theme = EditorView.theme({
    '&': { height: '100%', fontSize: '13px', backgroundColor: 'var(--panel)', color: 'var(--text)' },
    '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.55' },
    '.cm-content': { caretColor: 'var(--accent)' },
    '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
    '.cm-gutters': { backgroundColor: 'var(--panel)', color: 'var(--muted)', border: 'none' },
    '.cm-activeLine': { backgroundColor: 'var(--active-line)' },
    '.cm-activeLineGutter': { backgroundColor: 'var(--active-line)', color: 'var(--text)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: 'var(--selection) !important',
    },
    '.cm-selectionMatch': { backgroundColor: 'var(--selection-match)' },
    '.cm-tooltip': { backgroundColor: 'var(--panel-2)', border: '1px solid var(--border)', color: 'var(--text)' },
    '.cm-diagnostic': { fontFamily: 'var(--sans)' },
    '.cm-panels': { backgroundColor: 'var(--panel-2)', color: 'var(--text)' },
  })

  onMount(() => {
    const undo = () => (doc.undo(), true)
    const redo = () => (doc.redo(), true)
    const extensions: Extension[] = [
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      lintGutter(),
      highlightSpecialChars(),
      drawSelection(),
      indentOnInput(),
      indentUnit.of('    '),
      bracketMatching(),
      closeBrackets(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      kdlLanguage,
      kdlHighlight,
      theme,
      keymap.of([
        // The shared document keeps the undo history for every view.
        { key: 'Mod-z', run: undo, preventDefault: true },
        { key: 'Mod-y', mac: 'Mod-Shift-z', run: redo, preventDefault: true },
        { linux: 'Mod-Shift-z', run: redo, preventDefault: true },
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...foldKeymap,
        indentWithTab,
      ]),
      EditorView.domEventHandlers({
        focus: (_, v) => doc.touch(v),
      }),
      EditorView.updateListener.of((u) => {
        if (u.selectionSet) {
          const sel = u.state.selection.main
          memory.anchor = sel.anchor
          memory.head = sel.head
        }
        // Only the user moving the cursor selects in the scene; not edits, nor `select` from elsewhere.
        if (u.selectionSet && !u.docChanged && u.transactions.some((t) => t.isUserEvent('select') && !t.annotation(remote))) {
          doc.cursorMoved(u.state.selection.main.head)
        }
      }),
    ]

    const create = (text: string, anchor = 0, head = anchor) =>
      EditorState.create({
        doc: text,
        selection: EditorSelection.single(Math.min(anchor, text.length), Math.min(head, text.length)),
        extensions,
      })

    const text = doc.text.toString()
    const v = new EditorView({
      parent: host,
      state: create(text, memory.anchor, memory.head),
      dispatchTransactions(trs, v) {
        v.update(trs)
        for (const tr of trs) if (tr.docChanged && !tr.annotation(remote)) doc.local(tr, v)
      },
    })
    view = v
    const detach = doc.attach(v, (t) => v.setState(create(t)))
    const onScroll = () => (memory.scrollTop = v.scrollDOM.scrollTop)
    v.scrollDOM.addEventListener('scroll', onScroll)
    if (memory.scrollTop) requestAnimationFrame(() => (v.scrollDOM.scrollTop = memory.scrollTop ?? 0))
    return () => {
      v.scrollDOM.removeEventListener('scroll', onScroll)
      detach()
      v.destroy()
      view = undefined
    }
  })

  $effect(() => {
    if (!view) return
    const len = view.state.doc.length
    view.dispatch(
      setDiagnostics(
        view.state,
        diagnostics.map((d) => ({
          from: Math.min(d.range[0], len),
          to: Math.min(Math.max(d.range[1], d.range[0]), len),
          severity: d.severity,
          message: d.message + (d.label ? ` (${d.label})` : '') + (d.help ? `\n${d.help}` : ''),
        })),
      ),
    )
  })
</script>

<div class="editor" bind:this={host}></div>

<style>
  .editor {
    height: 100%;
    min-height: 0;
    overflow: hidden;
  }
</style>
