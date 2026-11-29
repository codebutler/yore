// A native scroll area for a terminal whose history is rendered virtually.
// The shared UI scrollbar stylesheet owns its appearance and browser input.
export class ScrollbackViewport {
  readonly element = document.createElement("div");
  readonly surface = document.createElement("div");
  readonly #extent = document.createElement("div");
  #lastScrollTop = 0;
  #cellHeight = 0;

  constructor(
    readonly read: () => { top: number; maxTop: number; cellHeight: number },
    readonly scrollTo: (top: number) => void,
  ) {
    this.element.setAttribute("aria-label", "Terminal scrollback");
    this.element.setAttribute("role", "region");
    Object.assign(this.element.style, {
      width: "100%",
      height: "100%",
      overflowX: "hidden",
      overflowY: "scroll",
      scrollbarGutter: "stable",
      overscrollBehavior: "contain",
      overflowAnchor: "none",
      position: "relative",
    });
    Object.assign(this.surface.style, { position: "sticky", top: "0", overflow: "hidden" });
    this.#extent.setAttribute("aria-hidden", "true");
    this.element.append(this.surface, this.#extent);
    this.element.addEventListener("scroll", this.#onScroll);
  }

  layout(): void {
    this.surface.style.height = `${String(this.element.clientHeight)}px`;
  }

  sync(): void {
    const { top, maxTop, cellHeight } = this.read();
    const height = this.element.clientHeight;
    if (!height || !cellHeight) return; // Keep the viewport while a tab is hidden.
    this.#cellHeight = cellHeight;
    this.#extent.style.height = `${String(maxTop * this.#cellHeight)}px`;
    const next = Math.max(0, Math.min(maxTop, top)) * this.#cellHeight;
    if (Math.abs(this.element.scrollTop - next) > 0.5) this.element.scrollTop = next;
    // Programmatic scroll events arrive later. Read the browser's rounded
    // result so those events cannot feed stale positions back into the engine.
    this.#lastScrollTop = this.element.scrollTop;
  }

  #onScroll = (): void => {
    if (this.element.scrollTop === this.#lastScrollTop || !this.#cellHeight) return;
    this.#lastScrollTop = this.element.scrollTop;
    const { maxTop } = this.read();
    const top = Math.max(0, Math.min(maxTop, Math.round(this.#lastScrollTop / this.#cellHeight)));
    this.scrollTo(top);
  };

  dispose(): void {
    this.element.removeEventListener("scroll", this.#onScroll);
    this.element.remove();
  }
}
