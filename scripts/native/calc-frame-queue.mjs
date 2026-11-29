/** @typedef {{generation:bigint,revision:number}} RenderTicket
 * @typedef {{generation:bigint,sequence:bigint,pixels:Uint8Array}} FrameCommit
 */
export class CalcFrameQueue {
  #dirtyRevision = 0;
  #consumedRevision = 0;
  /** @type {RenderTicket | null} */
  #rendering = null;
  /** @type {FrameCommit | null} */
  #pendingCommit = null;

  invalidate() {
    if (this.#dirtyRevision >= Number.MAX_SAFE_INTEGER)
      throw new Error("Calculator dirty revision exhausted");
    this.#dirtyRevision++;
    return this.#dirtyRevision;
  }

  get dirty() {
    return this.#dirtyRevision > this.#consumedRevision;
  }

  get pendingCommit() {
    return this.#pendingCommit;
  }

  /** @param {bigint} generation */
  beginRender(generation) {
    if (this.#rendering || this.#pendingCommit || !this.dirty) return null;
    const ticket = Object.freeze({ generation, revision: this.#dirtyRevision });
    this.#consumedRevision = ticket.revision;
    this.#rendering = ticket;
    return ticket;
  }

  /** @param {RenderTicket} ticket @param {FrameCommit | null} commit */
  finishRender(ticket, commit) {
    if (
      ticket !== this.#rendering ||
      !commit ||
      commit.generation !== ticket.generation ||
      this.#pendingCommit
    )
      throw new Error("Invalid Calculator render completion");
    this.#rendering = null;
    this.#pendingCommit = commit;
  }

  /** @param {RenderTicket} ticket */
  cancelRender(ticket) {
    if (ticket !== this.#rendering) throw new Error("Invalid Calculator render cancellation");
    this.#rendering = null;
    if (!this.dirty) this.invalidate();
  }

  /** @param {FrameCommit | null} commit */
  acceptPending(commit) {
    if (!commit || commit !== this.#pendingCommit)
      throw new Error("Invalid Calculator pending-frame acceptance");
    this.#pendingCommit = null;
    return commit;
  }

  /** @param {bigint | undefined} generation */
  discardPendingGeneration(generation) {
    if (!this.#pendingCommit || this.#pendingCommit.generation !== generation) return null;
    const discarded = this.#pendingCommit;
    this.#pendingCommit = null;
    return discarded;
  }

  get idle() {
    return !this.dirty && !this.#rendering && !this.#pendingCommit;
  }
}
