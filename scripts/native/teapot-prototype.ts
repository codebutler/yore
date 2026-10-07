// Explicit opt-in experiment. The normal Teapot launcher remains unchanged.
import { dlopen } from "bun:ffi";
import { createNativeStorage, startNativeDesktop } from "./desktop.ts";
import { mountToolkitWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { TeapotMotion } from "../../apps/teapot/motion.ts";
import { buildTeapotView } from "../../apps/teapot/view.ts";
import { claimCanvasSkia } from "../../sdk/gui/canvas-surface.ts";

const option = (name: string) => {
  const index = Bun.argv.indexOf(name);
  return index < 0 ? undefined : Bun.argv[index + 1];
};
const library = option("--library"),
  angle = option("--angle-cache"),
  profile = option("--profile");
if (!library || !angle || !profile)
  throw new Error(
    "Usage: bun scripts/native/teapot-prototype.ts --library <prototype-dylib> --angle-cache <verified-ANGLE-cache> --profile <disposable-profile> [--frames 120] [--screenshot <png>]",
  );
if (!profile.startsWith("/")) throw new Error("Prototype profile must be an absolute path");
const exercise = Bun.argv.includes("--exercise");
const frames = Number(option("--frames") ?? 120);
if (!Number.isSafeInteger(frames) || frames < 1) throw new Error("Invalid frame count");
const bridge = dlopen(library, {
  yw_drop: { args: ["u32"], returns: "i32" },
  yw_live: { args: [], returns: "u32" },
});
const worker = new Worker(new URL("./teapot-prototype-worker.ts", import.meta.url).href);
let pending:
  | { resolve: (value: { type: string; token?: number }) => void; reject: (error: unknown) => void }
  | undefined;
let failure: unknown;
let failed = false;
worker.onmessage = ({ data }) => {
  const current = pending;
  pending = undefined;
  if (data.type === "error") {
    failed = true;
    failure = new Error(data.message);
    current?.reject(failure);
  } else current?.resolve(data);
};
worker.onerror = (event) => {
  failed = true;
  failure = new Error(event.message);
  pending?.reject(failure);
  pending = undefined;
};
let workerExited = false;
const workerClosed = new Promise<void>((resolve) =>
  worker.addEventListener("close", () => {
    workerExited = true;
    pending?.reject(new Error("Prototype worker exited during a request"));
    pending = undefined;
    resolve();
  }),
);
function request(message: object, cleanup = false) {
  if (workerExited) return Promise.reject(new Error("Prototype worker has exited"));
  if (pending) throw new Error("Prototype already has an outstanding request");
  if (failed && !cleanup) return Promise.reject(failure);
  return new Promise<{ type: string; token?: number }>((resolve, reject) => {
    pending = { resolve, reject };
    worker.postMessage(message);
  });
}
let submitted: (() => void) | undefined;
const motion = new TeapotMotion();
let stopped = false;
let desktop: Awaited<ReturnType<typeof startNativeDesktop>> | undefined;
const errors: unknown[] = [];
try {
  await Bun.$`mkdir -p ${profile}`.quiet();
  const storage = createNativeStorage(profile);
  try {
    storage.local.setItem("yore.welcome.disabled", "1");
  } finally {
    storage.dispose();
  }
  desktop = await startNativeDesktop({
    library,
    profile,
    bootUser: "Teapot Test",
    trace(record) {
      if (record.kind === "frame-submitted") {
        const done = submitted;
        submitted = undefined;
        done?.();
      }
    },
  });
  const stop = () => {
    stopped = true;
    submitted?.();
    submitted = undefined;
  };
  void desktop.closed.then(stop, (error) => {
    errors.push(error);
    stop();
  });
  await desktop.ready;
  await request({ type: "init", library, angle });
  const mounted = await mountToolkitWindow(
    {
      app: "teapot",
      title: "Teapot — ANGLE prototype",
      width: 480,
      height: 400,
      minWidth: 200,
      minHeight: 160,
      onClose() {
        stopped = true;
        submitted?.();
        submitted = undefined;
      },
    },
    (window) => {
      const view = buildTeapotView(window, {
        onOrbit(dx, dy) {
          motion.orbit(dx, dy);
        },
        onResize() {},
        onFrameDue() {},
      });
      claimCanvasSkia(view.canvas.backing(1, 1));
      return view;
    },
  );
  const view = mounted.value!;
  const started = performance.now();
  motion.resetTime(started);
  let painted = 0;
  let orbitVerified = false,
    resizeVerified = false;
  for (; painted < frames && !stopped && desktop.active; painted++) {
    if (exercise && painted === 10) {
      const tree = desktop.renderer.host.renderer.tree(view.root.frameId());
      const bounds = tree.visualRect(view.canvas.id);
      const previousYaw = motion.yaw;
      for (const [type, x, y] of [
        ["down", 30, 40],
        ["move", 90, 70],
        ["up", 90, 70],
      ] as const)
        desktop.renderer.host.renderer.pointer(tree, {
          type,
          x: bounds.left + x,
          y: bounds.top + y,
          pointerId: 37,
          button: 0,
          buttons: type === "up" ? 0 : 1,
        });
      if (motion.yaw === previousYaw)
        throw new Error("Shared orbit interaction did not reach the renderer");
      orbitVerified = true;
      view.root.move(120, 80, 620, 420);
    }
    const size = view.canvas.measureLayout();
    if (exercise && painted > 10) {
      if (size.width < 600 || size.height < 400)
        throw new Error("Shared canvas did not follow window resize");
      resizeVerified = true;
    }
    const scale = desktop.renderer.window.poll().geometry.geometry.scale;
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    motion.advance(performance.now(), true);
    const result = await request({
      type: "draw",
      width,
      height,
      spin: motion.spin,
      yaw: motion.yaw,
      pitch: motion.pitch,
    });
    if (!result.token) throw new Error("Worker did not supply a texture");
    if (stopped || !desktop.active) {
      bridge.symbols.yw_drop(result.token);
      break;
    }
    const image = desktop.renderer.window.importWorkerFrame(result.token);
    const presented = new Promise<void>((resolve) => {
      submitted = resolve;
    });
    const host = desktop.renderer.host;
    const tree = host.inputRoots
      .snapshot()
      .roots.filter((root) => root.current())
      .map((root) => host.renderer.tree(root.rootId))
      .find((tree) => tree.scene.has(view.canvas.id));
    if (!tree) {
      image.delete();
      throw new Error("Teapot canvas is not mounted");
    }
    tree.canvasSurface(view.canvas.id).presentImage(image);
    await presented;
  }
  if (option("--screenshot") && desktop.active)
    await Bun.write(option("--screenshot")!, desktop.renderer.screenshot());
  console.log(
    JSON.stringify({
      frames: painted,
      orbitVerified,
      resizeVerified,
      milliseconds: performance.now() - started,
    }),
  );
} catch (error) {
  errors.push(error);
} finally {
  try {
    if (!workerExited) await request({ type: "dispose" }, true);
    await workerClosed;
  } catch (error) {
    errors.push(error);
  }
  try {
    await desktop?.dispose();
  } catch (error) {
    errors.push(error);
  }
  console.log(
    JSON.stringify({
      nativeResources: desktop?.renderer.native.resources ?? 0,
      angleResources: bridge.symbols.yw_live(),
    }),
  );
  bridge.close();
}
if (errors.length) throw new AggregateError(errors, "Teapot prototype failed");
