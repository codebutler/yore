// PrintHost — prints content that is never shown on screen (roadmap I15's
// `Widget.print()`, for documents a program composes only to print them:
// Wrench's code listing and its run-time `Printer`). Every window owns one,
// made on its first `printContent`; programs never make one.
//
// `Widget.print()` masks the desktop down to one live subtree. Content built
// only for paper needs a place in the live tree that does not paint: this box
// is 0×0, clipped and inert, so on screen nothing shows, nothing is focusable
// and nothing is read aloud. When its content prints, the host is an ANCESTOR
// of the printed subtree, and the print sheet un-clamps every ancestor (static,
// auto-sized, overflow visible) — so the content flows at the page's width and
// paginates like any other printed subtree. No app writes print CSS.
//
// The content is released (disposed) once the print has ended — its canvases'
// drawing threads and contexts with it — when the renderer says when that is.
// Under the `yore.print.hold` debugging flag the print stands for inspection
// until `yorePrint.release()`, and the content with it; a renderer that cannot
// say keeps it until the next print (or disposal).
//
// Paper is light: the content paints in the light scheme (`colorScheme`),
// canvases included, whatever mode the desktop is in.
//
// Paper canvases draw in software (`CanvasModes.drawInSoftware`): a long
// document holds many at once, and a browser keeps only so many WebGL
// contexts — past that it loses the oldest, the window's own canvases.

import type { PrintOptions } from "../../../platform/renderer/types.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { Widget } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Image } from "./image.ts";
import { Canvas, canvasModes } from "./canvas.ts";

/** The longest a print waits for its pictures and canvases, ms: one that
 *  never settles must not hold the print forever. */
const IMAGE_WAIT_MS = 5000;

/** The pictures in `root` that will load: they have an address and are not
 *  lazy (a lazy picture loads near the view, and paper is never near it). */
function loadingImages(root: WidgetNode): Image[] {
  const found: Image[] = [];
  const walk = (node: WidgetNode) => {
    if (node instanceof Image && node.getSource() && !node.isLazy()) found.push(node);
    for (const child of node.childNodes) walk(child);
  };
  walk(root);
  return found;
}

/** The canvases in `root`: each is drawn by its own thread (a painter
 *  worker), so its picture lands after it mounts. */
function canvasesIn(root: WidgetNode): Canvas[] {
  const found: Canvas[] = [];
  const walk = (node: WidgetNode) => {
    if (node instanceof Canvas) found.push(node);
    for (const child of node.childNodes) walk(child);
  };
  walk(root);
  return found;
}

/** An invisible place for what is only for paper: `Window.printContent`
 *  puts content in its window's host and prints it without ever showing it.
 *  Programs print through the window, never a host of their own. */
export class PrintHost extends Widget {
  #content: WidgetNode | null = null;

  /** Makes an empty, zero-size host. */
  constructor() {
    super("box");
    this.absolute().left(0).top(0).w(0).h(0).clip().inert();
  }

  /** Print `content` without ever showing it. It replaces — and disposes —
   *  whatever the previous print left here. The host must be mounted.
   *  Content with pictures prints once each has loaded (or failed): a
   *  renderer may decode a picture after it mounts (Skia does), and the
   *  print would otherwise show it blank. Likewise each canvas's first
   *  picture after it mounts (`Canvas.whenPainted`): a painter worker draws
   *  it after the canvas is shown, and a print in the same task would find
   *  every canvas empty. The content paints in light mode, and is released
   *  once the print has ended. */
  printContent(content: WidgetNode, options: PrintOptions = {}): this {
    this.#release();
    this.#content = content;
    widgetKernel(content).paint({ colorScheme: "light" });
    // Paper canvases draw in software: a long document holds many at once,
    // and each WebGL context past the browser's few would cost the oldest —
    // the window's own canvases on screen — theirs.
    for (const canvas of canvasesIn(content)) canvasModes(canvas).drawInSoftware();
    // Listen before mounting, so a picture that loads at once is heard.
    const images = loadingImages(content);
    const settled = images.map(
      (image) =>
        new Promise<void>((resolve) => {
          image.onLoad(resolve).onError(resolve);
        }),
    );
    this.child(content);
    for (const canvas of canvasesIn(content)) settled.push(canvas.whenPainted());
    if (!settled.length) {
      this.#print(content, options);
      return this;
    }
    let cancelTimeout = () => {};
    const timedOut = new Promise<void>((resolve) => {
      cancelTimeout = this.requireEnvironment().services.scheduler.delay(IMAGE_WAIT_MS, resolve);
    });
    void Promise.race([Promise.all(settled), timedOut]).then(() => {
      cancelTimeout();
      // A later print (or disposal) replaced this content: it is not printed.
      if (this.#content === content && content.lifecycle === "mounted")
        this.#print(content, options);
    });
    return this;
  }

  #print(content: WidgetNode, options: PrintOptions): void {
    const ended = widgetKernel(content).printTask(options);
    void ended?.then(() => {
      if (this.#content === content) this.#release();
    });
  }

  /** Drop the last printed content now (it is otherwise kept until the next
   *  print, for the print-hold flag). */
  clearContent(): this {
    this.#release();
    return this;
  }

  /** Disposes the host and what it last printed. */
  override dispose(): void {
    this.#release();
    super.dispose();
  }

  #release(): void {
    const previous = this.#content;
    this.#content = null;
    // Disposal detaches it from this host too.
    previous?.dispose();
  }
}
