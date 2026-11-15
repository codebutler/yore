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
 * reservation fails and the caller paints directly. Once the frame's own
 * bytes plus the new picture exceed `limit`, evicting cannot bring the total
 * under it, so nothing is evicted for the limit: sweeping every owner this
 * frame has not reached yet would only make it re-record them later in the
 * same frame (and every frame after). Only when the total would then pass
 * `ceiling` are the oldest unused owners evicted, as few as bring it under
 * the ceiling; when the frame's own bytes alone leave no room, nothing is
 * evicted and the reservation fails. A budget whose `ceiling`
 * does not exceed its `limit` has no such headroom and is a plain LRU. */
export interface PictureOwner {
  /** Drop the picture. `"evicted"` when the budget takes it to make room, so
   *  an owner's trace can tell a dropped picture from a first one. */
  releasePicture(reason?: "evicted"): void;
}
export class PictureBudget {
  /** Owner -> bytes, least recently used first. */
  readonly #entries = new Map<PictureOwner, number>();
  /** Owner -> the generation it was last reserved or touched in. */
  readonly #used = new Map<PictureOwner, number>();
  #generation = 0;
  #bytes = 0;
  /** Bytes of the entries reserved or touched in the current generation. */
  #protectedBytes = 0;
  #evictions = 0;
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
  /** Owners evicted to make room, since the budget was made. */
  get evictions(): number {
    return this.#evictions;
  }
  readonly #evictionListeners = new Set<() => void>();
  /** Hear each eviction (a debug view); returns the unsubscribe. */
  onEviction(listener: () => void): () => void {
    this.#evictionListeners.add(listener);
    return () => void this.#evictionListeners.delete(listener);
  }
  /** Start a new frame generation: every owner becomes evictable again until
   *  the frame reserves or touches it. */
  beginFrame(): void {
    this.#generation++;
    this.#protectedBytes = 0;
  }
  reserve(owner: PictureOwner, bytes: number): boolean {
    this.forget(owner);
    const protectFrame = this.#protectsFrame;
    if (bytes > (protectFrame ? this.ceiling : this.limit)) return false;
    // The frame alone is over the limit: no eviction can fit this picture
    // under it, so only the ceiling decides, and unused owners go only as
    // far as it needs (none when the frame's own bytes leave no room).
    const target =
      !protectFrame || this.#protectedBytes + bytes <= this.limit
        ? this.limit
        : this.#protectedBytes + bytes <= this.ceiling
          ? this.ceiling
          : null;
    if (target !== null)
      for (const candidate of this.#entries.keys()) {
        if (this.#bytes + bytes <= target) break;
        if (protectFrame && this.#used.get(candidate) === this.#generation) continue;
        this.forget(candidate);
        this.#evictions++;
        for (const listener of this.#evictionListeners) listener();
        candidate.releasePicture("evicted");
      }
    if (this.#bytes + bytes > this.limit && (!protectFrame || this.#bytes + bytes > this.ceiling))
      return false;
    this.#entries.set(owner, bytes);
    this.#used.set(owner, this.#generation);
    this.#bytes += bytes;
    this.#protectedBytes += bytes;
    return true;
  }
  touch(owner: PictureOwner): void {
    const bytes = this.#entries.get(owner);
    if (bytes === undefined) return;
    this.#entries.delete(owner);
    this.#entries.set(owner, bytes);
    if (this.#used.get(owner) !== this.#generation) this.#protectedBytes += bytes;
    this.#used.set(owner, this.#generation);
  }
  forget(owner: PictureOwner): void {
    const bytes = this.#entries.get(owner) ?? 0;
    if (this.#used.get(owner) === this.#generation) this.#protectedBytes -= bytes;
    this.#bytes -= bytes;
    this.#entries.delete(owner);
    this.#used.delete(owner);
  }
}
export const windowPictures = new PictureBudget();
/** Icon masks. They are drawn only inside cached window rasters, so no frame
 *  ever touches them and a window-raster overflow must not be able to evict
 *  them (an evicted mask restores asynchronously and invalidates every window
 *  using it). Masks are intrinsic-size images (a 24x24 icon is ~4.6 KiB), so a
 *  desktop's icon set is single-digit MiB; 32 MiB leaves an order of magnitude
 *  of room and 64 MiB is the hard stop for frame-protected growth. */
export const maskPictures = new PictureBudget(32 * 1024 * 1024, 64 * 1024 * 1024);
