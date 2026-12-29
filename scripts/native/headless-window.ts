// A native desktop window with no window: the same NativeSkiaWindow the SDL
// host gives the desktop, drawn into a CPU raster surface, fed input a
// script injects, and handing each presented frame's pixels to whoever
// records it. No SDL, no Metal, no display — it runs anywhere Bun and the
// native Skia library do (scripts/native/record-desktop.ts is its consumer).
//
// Input is the host's own event encoding (sdk/platform/native/skia/metal.mm
// ys_host_event): the desktop pump decodes it exactly as it decodes SDL's.
import type {
  NativeSkiaEvent,
  NativeSkiaStatus,
  NativeSkiaWindow,
} from "../../sdk/platform/native/skia/objects.ts";
import type { SkiaApi, SkiaCanvas, SkiaSurface } from "../../sdk/platform/renderer/skia-api.ts";
import type { SkiaDesktopGeometry } from "../../sdk/platform/renderer/skia-frame-contract.ts";

/** One presented frame: RGBA, unpremultiplied, sRGB, `width × height × 4`. */
export interface HeadlessFrame {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  /** performance.now() when it was presented. */
  readonly time: number;
}

export interface HeadlessWindowControls {
  /** Queues one host event (the ys_host_event values, and its text). */
  inject(values: readonly number[], text?: string): void;
  /** Hears every presented frame. */
  onFrame(listener: (frame: HeadlessFrame) => void): () => void;
  /** Draws over each frame after the desktop does (a pointer, a caption). */
  setOverlay(paint: ((canvas: SkiaCanvas) => void) | null): void;
  /** Where the injected pointer is. */
  pointer(): { x: number; y: number };
}

export type HeadlessWindow = NativeSkiaWindow & HeadlessWindowControls;

const RGBA = (kit: SkiaApi, width: number, height: number) => ({
  width,
  height,
  colorType: kit.ColorType.RGBA_8888,
  alphaType: kit.AlphaType.Unpremul,
  colorSpace: kit.ColorSpace.SRGB,
});

export function createHeadlessWindow(
  kit: SkiaApi,
  width: number,
  height: number,
  scale = 1,
): HeadlessWindow {
  let geometry: SkiaDesktopGeometry = {
    surfacePixels: { width: Math.round(width * scale), height: Math.round(height * scale) },
    geometry: { width, height, scale },
  };
  let revision = 1;
  let surface: SkiaSurface | null = null;
  let frameId = 0;
  let presentedFrame = 0;
  let presentedAt = 0;
  let disposed = false;
  let textInputActive = false;
  let overlay: ((canvas: SkiaCanvas) => void) | null = null;
  // The raster holds the last frame presented on it, and nothing else: false
  // until a frame is presented on a new raster, and after the overlay painted
  // into it (its pixels are not the desktop's, so the next frame repaints
  // everything — wlroots' software cursor). Buffer age is 1 only while true
  // and no overlay is installed.
  let complete = false;
  let pointer = { x: width / 2, y: height / 2 };
  let printState: "pending" | "printed" | "cancelled" = "cancelled";
  const queue: NativeSkiaEvent[] = [];
  const listeners = new Set<(frame: HeadlessFrame) => void>();
  const clipboard: { text: string | null; html: string | null; image: Uint8Array | null } = {
    text: null,
    html: null,
    image: null,
  };

  const assertOpen = () => {
    if (disposed) throw new Error("Headless window is disposed");
  };
  const surfaceFor = (pixels: { width: number; height: number }) => {
    if (surface && surface.width() === pixels.width && surface.height() === pixels.height)
      return surface;
    surface?.dispose();
    complete = false;
    surface = kit.MakeSurface(pixels.width, pixels.height);
    if (!surface)
      throw new Error(`Headless raster ${String(pixels.width)}×${String(pixels.height)} failed`);
    return surface;
  };

  return {
    importWorkerSurface: () => null,
    textAccessibilityGeometry() {},
    poll(): NativeSkiaStatus {
      assertOpen();
      return {
        geometry,
        revision,
        submitted: frameId,
        completed: frameId,
        inFlight: 0,
        presentedAt,
        presentedFrame,
        nativeNow: performance.now(),
        dark: false,
        reducedMotion: false,
        hidden: false,
        focused: true,
      };
    },
    events() {
      assertOpen();
      return queue.splice(0);
    },
    acquireFrame(requested) {
      assertOpen();
      const target = surfaceFor(requested.surfacePixels);
      const id = ++frameId;
      return {
        id,
        surface: target,
        bufferAge: complete && !overlay ? 1 : 0,
        // Every present reads the whole raster back, so the damage only says
        // which part is new; the readback does not need it.
        present() {
          const canvas = target.getCanvas();
          complete = false;
          if (overlay) overlay(canvas);
          target.flush();
          const pixels = canvas.readPixels(
            0,
            0,
            RGBA(kit, requested.surfacePixels.width, requested.surfacePixels.height),
          );
          presentedFrame = id;
          presentedAt = performance.now();
          if (!(pixels instanceof Uint8Array)) throw new Error("Headless frame readback failed");
          const frame = {
            width: requested.surfacePixels.width,
            height: requested.surfacePixels.height,
            pixels,
            time: presentedAt,
          };
          complete = !overlay;
          for (const listener of listeners) listener(frame);
          return true;
        },
        release() {},
      };
    },
    resize(w, h) {
      geometry = {
        surfacePixels: { width: Math.round(w * scale), height: Math.round(h * scale) },
        geometry: { width: w, height: h, scale },
      };
      revision++;
    },
    capture() {},
    relativeMouse() {},
    windowInfo: () => ({ id: 0, left: 0, top: 0 }),
    textInput(_rect, active = _rect !== null) {
      textInputActive = active;
    },
    textInputActive: () => textInputActive,
    textAccessibility() {},
    accessibilityTree() {},
    accessibilityWanted: () => 0,
    accessibilityTreeFrames() {},
    readClipboardText: () => clipboard.text,
    writeClipboardText(text) {
      clipboard.text = text;
      clipboard.html = null;
      return true;
    },
    readClipboardImage: () => clipboard.image,
    writeClipboardImage(png) {
      clipboard.image = png;
      return true;
    },
    readClipboardHtml: () => clipboard.html,
    writeClipboardRich(text, html) {
      clipboard.text = text;
      clipboard.html = html;
      return true;
    },
    exportFile: () => false,
    exportFiles: () => false,
    dragFiles: () => false,
    fileExportPending: () => false,
    printPdf(pdf, options) {
      if (!options.destination) {
        printState = "cancelled";
        return;
      }
      printState = "pending";
      void Bun.write(options.destination, pdf).then(
        () => (printState = "printed"),
        () => (printState = "cancelled"),
      );
    },
    printStatus: () => printState,
    dispose() {
      if (disposed) return;
      disposed = true;
      surface?.dispose();
      surface = null;
      listeners.clear();
    },
    inject(values, text = "") {
      assertOpen();
      const encoded = new Float64Array(16);
      encoded.set(values.slice(0, 16));
      encoded[1] = performance.now();
      encoded[12] = text.length;
      if (encoded[0] >= 2 && encoded[0] <= 5) pointer = { x: encoded[2], y: encoded[3] };
      queue.push({ values: encoded, text });
    },
    onFrame(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setOverlay(paint) {
      overlay = paint;
    },
    pointer: () => pointer,
  };
}
