// Undo / redo history of snapshots (strings, e.g. JSON of a project).
// Pure (no DOM), unit-tested under Node.
//
// `current` is the last committed state. A commit pushes the previous state on
// the undo stack, unless it continues the previous commit: same non-null key
// within `mergeMs` (a slider being dragged, arrow keys held down). Then the
// two edits form a single undo step.

export class History {
  constructor({ limit = 200, mergeMs = 1000 } = {}) {
    this.limit = limit;
    this.mergeMs = mergeMs;
    this.reset(null);
  }

  /** Forget everything; `state` becomes the starting point. */
  reset(state) {
    this.undoStack = [];
    this.redoStack = [];
    this.current = state;
    this.lastKey = null;
    this.lastAt = -Infinity;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  /**
   * Record a new state. Returns false if nothing changed.
   * @param {string} state
   * @param {string|null} [key] edits with the same key, close in time, merge
   * @param {number} [now] ms timestamp (UI time, injectable for tests)
   */
  commit(state, key = null, now = Date.now()) {
    if (state === this.current) return false;
    const merge = key !== null && key === this.lastKey && now - this.lastAt <= this.mergeMs && this.undoStack.length > 0;
    if (!merge) {
      this.undoStack.push(this.current);
      if (this.undoStack.length > this.limit) this.undoStack.shift();
    }
    this.redoStack = [];
    this.current = state;
    this.lastKey = key;
    this.lastAt = now;
    return true;
  }

  /** Replace the current state without an undo step (outside sync, not a user edit). */
  rebase(state) {
    this.current = state;
  }

  /** @returns {string|null} the state to restore, or null */
  undo() {
    if (!this.canUndo) return null;
    this.redoStack.push(this.current);
    this.current = this.undoStack.pop();
    this.lastKey = null;
    return this.current;
  }

  /** @returns {string|null} the state to restore, or null */
  redo() {
    if (!this.canRedo) return null;
    this.undoStack.push(this.current);
    this.current = this.redoStack.pop();
    this.lastKey = null;
    return this.current;
  }
}
