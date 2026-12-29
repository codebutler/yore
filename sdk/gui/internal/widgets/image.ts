// Retained Image widget (#950; toolkit consolidation PR 5 folded Img in).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import type { FileHost } from "../host-services.ts";
import { isWebAddress } from "../../../platform/web-address.ts";
import { keepOrigin, type WorkOrigin } from "../../../platform/work-origin.ts";
import { Widget, widgetDesignMode } from "./widget.ts";

/**
 * A picture, from an address (a file path's URL, or a data: URL), or
 * from a picture file (`file`). `lazy()` loads it only once it is near the
 * view.
 *
 * @example
 * ```wren
 * import "gui/pictures" for Image
 * var logo = Image.new().source("img/icons/pixelarticons/brush.svg").lazy().pixelated()
 * System.print(logo.fit) //> contain
 * ```
 *
 * @wren-control icon=image size=100x100 min=10x10 omit=KeyDown,KeyUp,Focus,Blur event=Click order=120
 * @wren-category Pictures
 * @wren-design-outline getFile
 */
export class Image extends Widget {
  #source: string | null = null;

  /** Makes an image from an address, with the text that describes it. */
  constructor(source?: string, alt = "") {
    super("image");
    this.content({ imageAlt: alt });
    if (source !== undefined) this.source(source);
  }

  /**
   * Sets the picture's address (null: none).
   *
   * @wren-design row=formula
   */
  source(value: string | null): this {
    this.#source = value;
    return this.#load();
  }

  /** A designer shows no picture from the web, only its place: the program loads
   *  it when it runs. */
  #load(): this {
    const source = this.#source;
    const held = source !== null && widgetDesignMode(this) && isWebAddress(source);
    return this.content({ imageSource: held ? undefined : (source ?? undefined) });
  }

  protected override designModeChanged(value: boolean): void {
    super.designModeChanged(value);
    this.#load();
  }

  /** The picture's address (null: none). */
  getSource(): string | null {
    return this.#source;
  }

  #file: string | null = null;
  /** Who gave the file: it is read for them, whoever shows the picture. */
  #asked: WorkOrigin = keepOrigin();
  #fileRequest = 0;
  #fileHooked = false;

  /**
   * Shows a picture file (a file's path; null: none), read through the files of the host it is shown on.
   *
   * @wren-design row=path label=Picture
   */
  file(path: string | null): this {
    this.#file = path;
    this.#asked = keepOrigin();
    const at = ++this.#fileRequest;
    if (!path) return this.source(null);
    const services = this.hostServices;
    if (services) this.#readFile(services.files, path, at);
    else if (!this.#fileHooked) {
      // Not on a host yet: the file it shows then is read when it joins one.
      this.#fileHooked = true;
      this.whenHostServices((joined) => {
        this.#fileHooked = false;
        if (this.#file) this.#readFile(joined.files, this.#file, this.#fileRequest);
      });
    }
    return this;
  }

  #readFile(files: FileHost | undefined, path: string, at: number): void {
    const url = files
      ? this.#asked(() => files.fileUrl(path)).catch(() => null)
      : Promise.resolve(null);
    void url.then((value) => {
      if (at === this.#fileRequest && this.lifecycle !== "disposed") this.source(value);
    });
  }

  /** The picture file shown, or null. */
  getFile(): string | null {
    return this.#file;
  }

  /** Loads the picture only once it is near the view (or, given false, at once). */
  lazy(value = true): this {
    return this.content({ imageDeferred: value || undefined });
  }

  /** Whether the picture loads only once it is near the view. */
  isLazy(): boolean {
    return this.state.content.imageDeferred === true;
  }

  // The picture fits itself to its room (`fit`): Fill may be smaller than it is.
  protected override fillsWithoutContentFloor(): boolean {
    return true;
  }

  /** Sets the text that describes the picture. */
  alt(value: string): this {
    return this.content({ imageAlt: value });
  }

  /** The text that describes the picture ("" for none). */
  getAlt(): string {
    return this.state.content.imageAlt ?? "";
  }

  /**
   * Sets how the picture fills the widget: "contain" (all of it shows, as large as fits),
   * "scale-down" (the same, but never larger than the picture itself), "cover" (it fills,
   * cropped) or "fill" (it stretches).
   *
   * @wren-design
   */
  fit(value: "contain" | "scale-down" | "cover" | "fill"): this {
    return this.content({ imageFit: value });
  }

  /** How the picture fills the widget ("contain" where none was set). */
  getFit(): "contain" | "scale-down" | "cover" | "fill" {
    return this.state.content.imageFit ?? "contain";
  }

  /** Follows a signal with how the picture fills the widget. */
  bindFit(value: ReadSignal<"contain" | "scale-down" | "cover" | "fill">): this {
    return this.own(effect(() => this.fit(value.get())));
  }

  /** Follows a signal with the picture's address. */
  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }

  /** The picture finished loading. */
  onLoad(handler: () => void): this {
    return this.onImageLoadEvent(() => {
      handler();
    });
  }

  /** The picture could not be loaded. */
  onError(handler: () => void): this {
    return this.onImageErrorEvent(() => {
      handler();
    });
  }
}
