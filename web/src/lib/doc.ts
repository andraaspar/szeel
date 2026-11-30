/**
 * The scene's text, shared by every code view. It owns the undo history; each
 * view keeps its own selection and scroll position, sends the changes typed
 * into it here, and receives the changes made anywhere else.
 */
import { Annotation, ChangeSet, EditorState, Text, Transaction } from '@codemirror/state'
import type { StateCommand, TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { history, redo as cmRedo, redoDepth, undo as cmUndo, undoDepth } from '@codemirror/commands'
import type { Change } from './edits'

/** Marks a transaction that copies into a view a change made somewhere else. */
export const remote = Annotation.define<boolean>()

export interface DocEvents {
  change(text: string): void
  /** The cursor moved to `pos`, in a view or because of an edit. */
  cursor(pos: number): void
  /** Whether there is anything to undo or redo; called when that may have changed. */
  history(canUndo: boolean, canRedo: boolean): void
}

interface Attached {
  view: EditorView
  /** Replaces the view's state with a fresh one holding `text`. */
  reset(text: string): void
}

function sorted(changes: Change[]) {
  return [...changes].sort((a, b) => a.from - b.from)
}

export class SceneDoc {
  private state = EditorState.create({ doc: '', extensions: [history()] })
  private attached: Attached[] = []
  /** The view last typed into or focused: undo moves its selection, and edits scroll it. */
  private last: EditorView | null = null

  constructor(private events: DocEvents) {}

  get text(): Text {
    return this.state.doc
  }

  /** Connects a view; returns a function that disconnects it. */
  attach(view: EditorView, reset: (text: string) => void): () => void {
    const a = { view, reset }
    this.attached.push(a)
    return () => {
      this.attached = this.attached.filter((x) => x !== a)
      if (this.last === view) this.last = null
    }
  }

  /** Notes the view the user is working in. */
  touch(view: EditorView) {
    this.last = view
  }

  /** A view's cursor moved without an edit. */
  cursorMoved(pos: number) {
    this.events.cursor(pos)
  }

  private target(): EditorView | null {
    return this.last ?? this.attached[0]?.view ?? null
  }

  /** Records a change typed into `view`, passing it on to the other views. */
  local(tr: Transaction, view: EditorView) {
    this.last = view
    this.state = this.state.update({ selection: tr.startState.selection, annotations: Transaction.addToHistory.of(false) }).state
    const annotations: Annotation<unknown>[] = [Transaction.addToHistory.of(tr.annotation(Transaction.addToHistory) ?? true)]
    const event = tr.annotation(Transaction.userEvent)
    if (event) annotations.push(Transaction.userEvent.of(event))
    const time = tr.annotation(Transaction.time)
    if (time) annotations.push(Transaction.time.of(time))
    this.update(this.state.update({ changes: tr.changes, selection: tr.selection, annotations }), view)
    this.events.cursor(tr.state.selection.main.head)
  }

  /** Makes `tr` (on this doc's state) the current state and copies its changes into the views but `except`. */
  private update(tr: Transaction, except?: EditorView) {
    this.state = tr.state
    if (tr.docChanged) {
      for (const { view } of this.attached) {
        if (view !== except) view.dispatch({ changes: tr.changes, annotations: remote.of(true) })
      }
      this.events.change(this.state.doc.toString())
    }
    this.events.history(undoDepth(this.state) > 0, redoDepth(this.state) > 0)
  }

  /** Takes the selection from the view in use, so undo can restore it. */
  private syncSelection() {
    const view = this.target()
    if (view && view.state.doc.eq(this.state.doc)) {
      this.state = this.state.update({ selection: view.state.selection, annotations: Transaction.addToHistory.of(false) }).state
    }
  }

  private commit(spec: TransactionSpec) {
    this.update(this.state.update(spec))
  }

  /** Replaces the whole text, starting a fresh undo history. */
  load(text: string) {
    this.state = EditorState.create({ doc: text, extensions: [history()] })
    for (const a of this.attached) a.reset(text)
    this.events.change(text)
    this.events.cursor(0)
    this.events.history(false, false)
  }

  undo() {
    this.runHistory(cmUndo)
  }

  redo() {
    this.runHistory(cmRedo)
  }

  private runHistory(command: StateCommand) {
    this.syncSelection()
    command({
      state: this.state,
      dispatch: (tr) => {
        this.update(tr)
        this.target()?.dispatch({ selection: tr.newSelection, scrollIntoView: true })
      },
    })
  }

  /** Applies `changes` as one undoable edit, then selects `selectFrom`–`selectTo` (mapped through them). */
  apply(changes: Change[], selectFrom?: number, selectTo?: number) {
    this.syncSelection()
    const set = ChangeSet.of(sorted(changes), this.state.doc.length)
    this.commit({ changes: set, userEvent: 'input' })
    if (selectFrom !== undefined) this.select(set.mapPos(selectFrom, 1), set.mapPos(selectTo ?? selectFrom, 1))
  }

  /** Selects a range in every view, scrolling the one in use to it. */
  select(from: number, to = from) {
    const len = this.state.doc.length
    const target = this.target()
    for (const { view } of this.attached) {
      view.dispatch({
        selection: { anchor: Math.min(from, len), head: Math.min(to, len) },
        scrollIntoView: view === target,
      })
    }
  }

  focus() {
    this.target()?.focus()
  }

  // --- Transient edits: a drag rewrites the text many times but is undone in one step.

  private base: Text | null = null
  private prev: ChangeSet | null = null

  /** Starts a transient edit; later `transient` changes are relative to the text as it is now. */
  beginTransient() {
    this.syncSelection()
    this.base = this.state.doc
    this.prev = ChangeSet.empty(this.base.length)
  }

  transient(changes: Change[]) {
    if (!this.base || !this.prev) return
    const next = ChangeSet.of(sorted(changes), this.base.length)
    this.commit({ changes: this.prev.invert(this.base).compose(next), annotations: Transaction.addToHistory.of(false) })
    this.prev = next
  }

  /** Ends a transient edit, recording its net change as a single undo step. */
  commitTransient() {
    if (!this.base || !this.prev) return
    const [b, p] = [this.base, this.prev]
    this.base = this.prev = null
    if (p.empty) return
    this.commit({ changes: p.invert(b), annotations: Transaction.addToHistory.of(false) })
    this.commit({ changes: p, userEvent: 'input.drag' })
  }
}
