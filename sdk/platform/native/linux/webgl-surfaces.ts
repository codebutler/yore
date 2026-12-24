// WebGL in an app's workers on Linux: ANGLE on the system's OpenGL ES
// (../yore-native/src/webgl/card.rs). Its libraries are loaded when an app
// first asks for a canvas with WebGL; an app that never does has none of it.
import type { SkiaImage } from "../../renderer/skia-api.ts";
import type { SkiaWorkerSurfaces } from "../../renderer/skia-renderer.ts";
import { createNativeWorkerSurfaces, type NativeWorkerSurfaces } from "../webgl/worker-surfaces.ts";
// @ts-expect-error -- Bun FFI is available only in the native runtime.
import * as runtimeFFI from "bun:ffi";

/** The part of the native library that says what this computer can do. */
export interface WebGLDriver {
  /** The processor draws in place of a graphics card, or that is not known. */
  inSoftware(): boolean;
  /** Loads ANGLE; throws with the reason where it cannot run. */
  start(): void;
  /** The surface's newest frame, as an image of the native library; null when
   *  there is nothing newer. */
  picture(surface: number): number | null;
}

interface DriverSymbols {
  yw_error(): string;
  yw_in_software(): number;
  yw_ready(directory: Uint8Array): number;
  yw_surface_picture(surface: number): number;
}

export function openWebGLDriver(library: string, angleDirectory: string): WebGLDriver {
  const { symbols: s } = runtimeFFI.dlopen(library, {
    yw_error: { args: [], returns: "cstring" },
    yw_in_software: { args: [], returns: "i32" },
    yw_ready: { args: ["cstring"], returns: "i32" },
    yw_surface_picture: { args: ["u32"], returns: "u32" },
  }) as { symbols: DriverSymbols };
  return {
    inSoftware: () => s.yw_in_software() !== 0,
    start() {
      if (!s.yw_ready(new TextEncoder().encode(`${angleDirectory}\0`)))
        throw new Error(s.yw_error() || "ANGLE did not start");
    },
    picture(surface) {
      const image = s.yw_surface_picture(surface);
      if (image) return image;
      const error = s.yw_error();
      if (error) throw new Error(error);
      return null;
    },
  };
}

export interface LinuxWebGLOptions {
  readonly library: string;
  readonly angleDirectory: string;
  /** `YORE_WEBGL_CARD=1`: what has not been seen on a real graphics card yet is
   *  tried. The library reads it too, and shares its frames then. */
  readonly tryCard: boolean;
  /** The canvases that need no WebGL. */
  readonly rest: SkiaWorkerSurfaces;
  readonly adopt: (image: number) => SkiaImage;
  readonly driver?: () => WebGLDriver;
  readonly surfaces?: typeof createNativeWorkerSurfaces;
}

/** `rest`, with the canvases that are drawn with WebGL beside its own. One
 *  that can do without (`webgl-or-software`) draws by itself on the processor:
 *  without a graphics card that is the faster way, and with one WebGL is still to
 *  be tried (`tryCard`). */
export function linuxWebGLSurfaces({
  library,
  angleDirectory,
  tryCard,
  rest,
  adopt,
  driver = () => openWebGLDriver(library, angleDirectory),
  surfaces = createNativeWorkerSurfaces,
}: LinuxWebGLOptions): SkiaWorkerSurfaces {
  let loaded: WebGLDriver | null = null;
  let started: NativeWorkerSurfaces | "refused" | null = null;
  const webgl = (): NativeWorkerSurfaces | null => {
    if (started === null) {
      const from = (loaded ??= driver());
      try {
        from.start();
        started = surfaces({
          library,
          angleDirectory,
          window: {
            importWorkerSurface(surface) {
              const image = from.picture(surface);
              return image === null ? null : adopt(image);
            },
          },
        });
      } catch (error) {
        started = "refused";
        console.warn("[webgl]", error instanceof Error ? error.message : String(error));
      }
    }
    return started === "refused" ? null : started;
  };
  return {
    ...rest,
    open(width, height, context, onFrame) {
      if (context === "offscreen") return rest.open(width, height, context, onFrame);
      if (context === "webgl-or-software") {
        const native = tryCard && !(loaded ??= driver()).inSoftware() ? webgl() : null;
        return (native ?? rest).open(width, height, context, onFrame);
      }
      const native = webgl();
      if (!native)
        throw new Error("it needs WebGL, which this computer's graphics driver does not have");
      return native.open(width, height, context, onFrame);
    },
  };
}
