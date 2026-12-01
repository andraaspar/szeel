/** How long a value set in a view is held after release, should the scene never show it (e.g. the edit was refused). */
export const HOLD_MS = 1500

/** A value the user set, shown until the scene's value matches it (or HOLD_MS after release). */
export class Held<T> {
  value = $state<T | null>(null)
  #timer: ReturnType<typeof setTimeout> | undefined

  /** Holds `v` until released, e.g. for the length of a drag. */
  hold(v: T) {
    clearTimeout(this.#timer)
    this.value = v
  }

  /** Stops holding the value HOLD_MS from now, unless the scene catches up with it first. */
  release() {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => (this.value = null), HOLD_MS)
  }

  /** Drops the held value if `scene` matches it; call from an $effect, not while a gesture is on. */
  settle(scene: T | null, same: (a: T, b: T) => boolean) {
    if (this.value !== null && scene !== null && same(this.value, scene)) this.value = null
  }

  dispose() {
    clearTimeout(this.#timer)
  }
}
