/** Conservative retained GPU budget: surface plus snapshot (which may share
 * storage until the next write). One LRU across all windows/hosts. */
export interface PictureOwner {
  releasePicture(): void;
}
export class PictureBudget {
  readonly #entries = new Map<PictureOwner, number>();
  #bytes = 0;
  constructor(readonly limit = 64 * 1024 * 1024) {}
  get bytes(): number {
    return this.#bytes;
  }
  get size(): number {
    return this.#entries.size;
  }
  reserve(owner: PictureOwner, bytes: number): boolean {
    this.forget(owner);
    if (bytes > this.limit) return false;
    while (this.#bytes + bytes > this.limit) {
      const oldest = this.#entries.keys().next().value;
      if (!oldest) break;
      this.forget(oldest);
      oldest.releasePicture();
    }
    this.#entries.set(owner, bytes);
    this.#bytes += bytes;
    return true;
  }
  touch(owner: PictureOwner): void {
    const bytes = this.#entries.get(owner);
    if (bytes === undefined) return;
    this.#entries.delete(owner);
    this.#entries.set(owner, bytes);
  }
  forget(owner: PictureOwner): void {
    this.#bytes -= this.#entries.get(owner) ?? 0;
    this.#entries.delete(owner);
  }
}
export const windowPictures = new PictureBudget();
