import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
// Test worker for projectM on a native WebGL2 surface: the platform host
// (sdk/platform/vendors/projectm-worker-host.ts) on the surface the test
// posts as `{ canvas }`, the vendored engine and preset pack, one preset by
// name, and 60 frames of a 440 Hz sine. Each frame's pixels are read just
// before its commit (the drawing buffer is not preserved past one), so the
// reply says what projectM drew: `{ lit, colors, max, firstError, glError, … }`.
import { installProjectMWorkerHost } from "../../../sdk/platform/vendors/projectm-worker-host.ts";
import { openPlatformWorkerWebGL } from "../../../sdk/platform/webgl-worker.ts";
import type {
  WorkerSurfaceValue,
  WorkerWebGL,
} from "../../../sdk/platform/renderer/worker-surface-contract.ts";
import { decodePresetPack } from "../../../sdk/lib/milkdrop/preset-pack.ts";
import { gunzip } from "../../../sdk/lib/milkdrop/internal/gunzip.ts";

interface Request {
  readonly canvas: WorkerSurfaceValue;
  readonly width: number;
  readonly height: number;
  readonly folder: string;
  readonly preset: string;
  readonly frames: number;
}

const trace = process.env.YORE_FIXTURE_TRACE
  ? (text: string) => {
      console.error(`[milkdrop-gpu] ${text}`);
    }
  : () => {};

const SAMPLE_RATE = 44_100;
const SAMPLES_PER_FRAME = 1024;

/** One frame's worth of a 440 Hz sine as projectM's unsigned 8-bit mono. */
function sine(frame: number): Uint8Array {
  const out = new Uint8Array(SAMPLES_PER_FRAME);
  for (let i = 0; i < out.length; i++) {
    const n = frame * SAMPLES_PER_FRAME + i;
    out[i] = Math.round(128 + 127 * Math.sin((2 * Math.PI * 440 * n) / SAMPLE_RATE));
  }
  return out;
}

/** Diagnostics (`YORE_FIXTURE_GLTRACE=1`): names each GL call that raises an
 *  error, with its arguments and the draw framebuffer's status;
 *  `YORE_FIXTURE_GLTRACE=all` also logs every call. */
function traceGl(gl: WebGLRenderingContext, every: boolean): void {
  const target = gl as unknown as Record<string, unknown>;
  const getError = gl.getError.bind(gl);
  const describe = (args: unknown[]) =>
    args
      .map((a) => {
        if (typeof a !== "object" || a === null) return String(a);
        const constructor: unknown = Reflect.get(a, "constructor");
        if (
          constructor === null ||
          (typeof constructor !== "object" && typeof constructor !== "function")
        )
          return "object";
        const name: unknown = Reflect.get(constructor, "name");
        const text: unknown = Reflect.apply(Array.prototype.join, [name ?? "object"], [""]);
        if (typeof text !== "string")
          throw new TypeError("GL argument name did not format as text");
        return text;
      })
      .join(", ");
  const names = new Set<string>();
  for (let proto: object | null = gl; proto && proto !== Object.prototype; ) {
    for (const name of Object.getOwnPropertyNames(proto)) names.add(name);
    const parent: unknown = Object.getPrototypeOf(proto);
    if (parent !== null && typeof parent !== "object" && typeof parent !== "function")
      throw new TypeError("GL prototype is not an object");
    proto = parent;
  }
  for (const name of names) {
    if (name === "getError" || name === "constructor") continue;
    const value = Reflect.get(target, name);
    if (typeof value !== "function") continue;
    const fn = value as (...args: unknown[]) => unknown;
    target[name] = (...args: unknown[]) => {
      const result = fn.apply(gl, args);
      const error = getError();
      if (every) console.error(`[gl-call] ${name}(${describe(args)})`);
      if (error) {
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER).toString(16);
        console.error(
          `[gl-error] ${name}(${describe(args)}) -> 0x${error.toString(16)}, fb 0x${status}`,
        );
      }
      return result;
    };
  }
}

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    const packUrl = new URL("../../../vendor/projectm/cream-of-the-crop.pack", import.meta.url);
    const pack = decodePresetPack(await gunzip(await Bun.file(packUrl).arrayBuffer()));
    const matches = pack.presets.flatMap((info, index) =>
      info.folder === data.folder && info.name === data.preset ? [index] : [],
    );
    if (matches.length !== 1) {
      postMessage({ error: `${String(matches.length)} presets named ${data.preset}` });
      return;
    }
    const index = requiredFixtureValue(matches[0], "Expected fixture value: matches[0]");

    let view: WorkerWebGL | null = null;
    let frame = 0;
    let firstError: { frame: number; error: number } | null = null;
    let pixels = new Uint8Array(0);
    const events: string[] = [];
    const host = await installProjectMWorkerHost(data.canvas, {
      moduleUrl: new URL("../../../vendor/projectm/projectm.mjs", import.meta.url).href,
      width: data.width,
      height: data.height,
      log: trace,
      onFrame: () => {},
      onPresetLoaded: (i) => events.push(`loaded ${String(i)}`),
      onPresetFailed: (i, reason) => events.push(`failed ${String(i)}: ${reason}`),
      onFatal: (text) => events.push(`fatal: ${text}`),
      async openWebGL(surface, attributes, options) {
        const opened = await openPlatformWorkerWebGL(surface, attributes, options);
        if (!opened) return null;
        view = opened;
        if (process.env.YORE_FIXTURE_GLTRACE)
          traceGl(opened.gl, process.env.YORE_FIXTURE_GLTRACE === "all");
        const commit = opened.commit.bind(opened);
        // Read what projectM drew before the commit hands the buffer over.
        opened.commit = () => {
          const gl = opened.gl;
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          pixels = new Uint8Array(opened.width * opened.height * 4);
          gl.readPixels(0, 0, opened.width, opened.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          const error = gl.getError();
          if (error && !firstError) firstError = { frame, error };
          return commit();
        };
        return opened;
      },
    });
    host.setTextures(pack.textures);
    host.load(index, pack.presetText(index), false);
    let committed = 0;
    for (frame = 1; frame <= data.frames; frame++) {
      host.addAudio(sine(frame));
      if (host.render()) committed++;
    }
    const readView = (): WorkerWebGL | null => view;
    const glError = readView()?.gl.getError() ?? -1;
    let lit = 0;
    let max = 0;
    const colors = new Set<number>();
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b] = [
        requiredFixtureValue(pixels[i], "Expected fixture value: pixels[i]"),
        requiredFixtureValue(pixels[i + 1], "Expected fixture value: pixels[i + 1]"),
        requiredFixtureValue(pixels[i + 2], "Expected fixture value: pixels[i + 2]"),
      ];
      const brightest = Math.max(r, g, b);
      if (brightest > 16) lit++;
      max = Math.max(max, brightest);
      colors.add((r << 16) | (g << 8) | b);
    }
    host.dispose();
    postMessage({
      index,
      events,
      frames: data.frames,
      committed,
      pixels: pixels.length / 4,
      lit,
      colors: colors.size,
      max,
      firstError,
      glError,
    });
  } catch (error) {
    postMessage({ error: String(error instanceof Error ? (error.stack ?? error) : error) });
  }
};
