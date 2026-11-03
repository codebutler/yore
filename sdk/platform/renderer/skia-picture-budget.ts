/** Conservative retained GPU budget: surface plus snapshot (which may share
 * storage until the next write). One LRU across all windows/hosts.
 *
 * `limit` is the steady-state target. A frame is a generation
 * (`beginFrame`): an owner reserved or touched in the current generation is
 * in use by that frame, and evicting it would make the frame re-record the
 * picture it is about to draw (measured: ten windows at scale 2 thrash a
 * 64 MiB LRU and every window re-records every frame). So a reservation only
 * evicts owners the current frame has not used. While the frame's own
 * pictures exceed `limit`, the total may grow up to `ceiling`; past that the
 * reservation fails and the caller paints directly. A budget whose `ceiling`
 * does not exceed its `limit` has no such headroom and is a plain LRU. */
export interface PictureOwner {
  releasePicture(): void;
}
export class PictureBudget {
  /** Owner -> bytes, least recently used first. */
  readonly #entries = new Map<PictureOwner, number>();
  /** Owner -> the generation it was last reserved or touched in. */
  readonly #used = new Map<PictureOwner, number>();
  #generation = 0;
  #bytes = 0;
  /** Decided at construction, so a caller that later overrides `limit`
   *  (tests, perf scripts) does not turn a plain LRU into a frame-protected
   *  one whose owners are never marked unused. */
  readonly #protectsFrame: boolean;
  constructor(
    readonly limit = 64 * 1024 * 1024,
    readonly ceiling = 512 * 1024 * 1024,
  ) {
    this.#protectsFrame = ceiling > limit;
  }
  get bytes(): number {
    return this.#bytes;
  }
  get size(): number {
    return this.#entries.size;
  }
  /** Start a new frame generation: every owner becomes evictable again until
   *  the frame reserves or touches it. */
  beginFrame(): void {
    this.#generation++;
  }
  reserve(owner: PictureOwner, bytes: number): boolean {
    this.forget(owner);
    const protectFrame = this.#protectsFrame;
    if (bytes > (protectFrame ? this.ceiling : this.limit)) return false;
    for (const candidate of this.#entries.keys()) {
      if (this.#bytes + bytes <= this.limit) break;
      if (protectFrame && this.#used.get(candidate) === this.#generation) continue;
      this.forget(candidate);
      candidate.releasePicture();
    }
    if (this.#bytes + bytes > this.limit && (!protectFrame || this.#bytes + bytes > this.ceiling))
      return false;
    this.#entries.set(owner, bytes);
    this.#used.set(owner, this.#generation);
    this.#bytes += bytes;
    return true;
  }
  touch(owner: PictureOwner): void {
    const bytes = this.#entries.get(owner);
    if (bytes === undefined) return;
    this.#entries.delete(owner);
    this.#entries.set(owner, bytes);
    this.#used.set(owner, this.#generation);
  }
  forget(owner: PictureOwner): void {
    this.#bytes -= this.#entries.get(owner) ?? 0;
    this.#entries.delete(owner);
    this.#used.delete(owner);
  }
}
export const windowPictures = new PictureBudget();
