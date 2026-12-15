#!/usr/bin/env bun
import { yoreFilePanelHost } from "../../sdk/system/dialog/internal/file-picker.ts";
import { requiredValue } from "../../sdk/platform/required-value.ts";
import { bindMeshHost } from "../../sdk/gui/internal/mesh-host.ts";
import { createMeshHost } from "../../sdk/platform/renderer/mesh-host.ts";
import {
  bindDesktopWorkerFactories,
  hasDesktopWorkerFactories,
} from "../../shell/desktop-worker-factories.ts";
import { nativeWorkerFactories } from "./worker-factories.ts";
import {
  bindGeneratedBindingsSource,
  hasGeneratedBindingsSource,
} from "../../sdk/wren/generated-bindings-source.ts";
import { fullGeneratedBindings } from "../../sdk/wren/full-generated-bindings.ts";
import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
import { networkInterfaces } from "node:os";
import {
  validateServiceStores,
  validateServiceRow,
} from "../../sdk/platform/service-storage-host.ts";
import {
  decodeNativePointer,
  decodeNativeSdlWheelRecord,
} from "../../sdk/platform/native/native-input-decoder.ts";
import { notify } from "../../sdk/system/notify.ts";
import {
  bindDesktopRemoteInput,
  onRemoteDesktopControlChange,
  remoteDesktopControlActive,
  remoteDesktopPointerId,
  remoteDesktopPointerLockDelegate,
} from "../../sdk/platform/desktop-remote-input.ts";
import { revokeRemoteDesktopControl } from "../../sdk/net/remote-desktop-host.ts";
// Native host capabilities for the one shared shell boot. Application source
// and assets load directly from this checkout; there is no app bundle here.
import type { SessionAction } from "../../sdk/platform/session.ts";
import { createNativeTextAccessibility } from "../../sdk/platform/native/text-accessibility.ts";
import { createNativeAccessibilityTree } from "../../sdk/platform/native/accessibility-tree.ts";
import { createExternalFileDrop } from "../../sdk/platform/native/external-file-drop.ts";
import { createRecordStore } from "./record-store.ts";
import { createNativeStorage } from "./storage.ts";
export { createNativeStorage } from "./storage.ts";
import { nativeLocalMedia } from "./local-media.ts";
import { nativeDiskCapacity } from "./disk-capacity.ts";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { UiEnvironmentServices } from "../../sdk/platform/ui-environment.ts";
import type { SkiaDesktopEnvironment } from "../../sdk/platform/renderer/skia-desktop-environment.ts";
import type {
  SkiaPointerLockHost,
  SkiaWorkerSurfaces,
} from "../../sdk/platform/renderer/skia-renderer.ts";
import {
  skiaAccessibleAction,
  skiaAccessibleDesktop,
  skiaAccessibleDesktopRevision,
  skiaAccessibleFrame,
  skiaControlBounds,
  skiaKeyboardIngress,
  skiaDesktopBackgroundAt,
  skiaPointerCursorAt,
} from "../../sdk/platform/renderer/skia-desktop-queries.ts";
import type { ControlBounds } from "../../sdk/platform/display.ts";
import type { RawInputSample } from "../../sdk/platform/input.ts";
import { desktopPointerActionService } from "../../sdk/platform/input.ts";
import type { createNativeSkia, NativeSkiaWindow } from "../../sdk/platform/native/skia/ffi.ts";
import { serialize, deserialize } from "node:v8";
import type { IdentityPersistence } from "../../sdk/system/identity/internal/identity-persistence.ts";
import type { IdentityRecord } from "../../sdk/system/identity/internal/identity-storage.ts";
import type { NetFsIdentity } from "../../sdk/system/neighbors/identity.ts";
import { resolve, relative, sep, dirname, join } from "node:path";
import type {
  ServiceDatabaseName,
  ServiceStorageHost,
  ServiceStorageTransaction,
  ServiceStoreName,
} from "../../sdk/platform/service-storage-host.ts";
import { createAppearancePreferences } from "../../sdk/system/appearance/internal/preferences.ts";
import { bindPreferences } from "../../sdk/platform/preferences.ts";
import { nativeShortcutModifiers } from "../../sdk/platform/native/native-sdl-shortcut-key.ts";
import { nativeWorkerHost } from "../../sdk/platform/native/worker-host.ts";
import { bindPdfExportHost, hasPdfExportHost } from "../../sdk/platform/pdf-export.ts";
import { jsPdfExportHost } from "../../sdk/platform/vendors/jspdf-export-host.ts";
import {
  bindProgramDiscInstaller,
  hasProgramDiscInstaller,
} from "../../sdk/system/program/internal/disc-installer.ts";
import { packageDiscInstaller } from "../../sdk/system/packages/internal/program-disc-installer.ts";
import { bindCompressionHost, hasCompressionHost } from "../../sdk/platform/compression.ts";
import { streamCompressionHost } from "../../sdk/platform/stream-compression.ts";
import { bindWorkerHost } from "../../sdk/platform/worker-host.ts";
import { bindWasmHost, hasWasmHost } from "../../sdk/platform/wasm.ts";
import { engineWasmHost } from "../../sdk/platform/engine-wasm.ts";
import { bindGamepadHost } from "../../sdk/platform/gamepads.ts";
import {
  clearNativeGamepads,
  nativeGamepadEvent,
  nativeGamepadHost,
} from "../../sdk/platform/native/gamepads.ts";
import { bindWebDocumentHost } from "../../sdk/platform/web-document-host.ts";
import { createNativeWebDocumentHost } from "../../sdk/platform/native/web-document-host.ts";
import { createPresentRetryBackoff } from "./native-desktop-present-retry.ts";

/** How often the native desktop pumps its window, ms. */
const NATIVE_PUMP_INTERVAL_MS = 4;
/** The longest a frame with no drawable waits before it is presented again, ms. */
const PRESENT_RETRY_MAX_MS = 250;

/** Owns the actual native event timer and awaited teardown. A failed pump
 * stops admission immediately and remains a failure after resources close. */
export function createNativeDesktopLifetime(
  cleanups: Array<() => void | Promise<void>>,
  suspendListeners: Set<() => void>,
) {
  let active = true;
  let closing: Promise<void> | null = null;
  const terminalFailures: unknown[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let resolveClosed!: () => void;
  let rejectClosed!: (error: unknown) => void;
  const closed = new Promise<void>((resolve, reject) => {
    resolveClosed = resolve;
    rejectClosed = reject;
  });
  // A startup failure can occur before callers receive the closed promise.
  void closed.catch(() => {});
  function dispose(): Promise<void> {
    if (closing) return closing;
    active = false;
    if (timer !== null) clearInterval(timer);
    timer = null;
    closing = Promise.resolve().then(async () => {
      const cleanupFailures: unknown[] = [];
      for (const listener of suspendListeners)
        try {
          listener();
        } catch (error) {
          cleanupFailures.push(error);
        }
      suspendListeners.clear();
      for (const cleanup of cleanups.splice(0).reverse())
        try {
          await cleanup();
        } catch (error) {
          cleanupFailures.push(error);
        }
      const failures = [
        ...terminalFailures,
        ...cleanupFailures.filter((error) => !terminalFailures.includes(error)),
      ];
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "Native desktop shutdown failed");
    });
    closing.then(resolveClosed, rejectClosed);
    return closing;
  }
  return {
    closed,
    dispose,
    fail(error: unknown): Promise<void> {
      terminalFailures.push(error);
      return dispose();
    },
    get active() {
      return active;
    },
    startPump(pump: () => void): void {
      if (!active || timer !== null) throw new Error("Native desktop pump cannot start");
      timer = setInterval(() => {
        if (!active) return;
        try {
          pump();
        } catch (error) {
          terminalFailures.push(error);
          // closed reports the failure, including any teardown failures.
          void dispose().catch(() => {});
        }
      }, NATIVE_PUMP_INTERVAL_MS);
    },
  };
}

/** One profile-owned database for service records. The contract keeps the
 * Nostr and YoreWeb policies above this adapter; SQLite only supplies atomic
 * transactions and structured values. */
export function createNativeServiceStorage(
  directory: string,
): ServiceStorageHost & { dispose(): Promise<void> } {
  const records = createRecordStore<unknown>({
    path: resolve(directory, "yore-service-storage.sqlite3"),
    table: "service_records",
    scope: ["database_name", "store_name"],
    valueType: "BLOB",
    name: "Native service storage",
    transactionName: "Service transaction",
    encode: serialize,
    decode(value): unknown {
      if (!(value instanceof Uint8Array))
        throw new TypeError("Native serialized record is not binary");
      return deserialize(value);
    },
  });
  return {
    transaction<T>(
      name: ServiceDatabaseName,
      stores: readonly ServiceStoreName[],
      mode: "readonly" | "readwrite",
      operation: (transaction: ServiceStorageTransaction) => Promise<T>,
    ): Promise<T> {
      try {
        validateServiceStores(name, stores);
      } catch (error) {
        return promiseFrom(() => {
          throw error;
        });
      }
      return records.transactionAsync(mode, async (tx) => {
        function scope(store: ServiceStoreName) {
          if (!stores.includes(store)) throw new TypeError(`Store ${store} is outside transaction`);
          return [name, store];
        }
        return operation({
          get(store, key) {
            return promiseFrom(() => {
              return tx.get(scope(store), key) ?? null;
            });
          },
          put(store, key, value) {
            return promiseFrom(() => {
              validateServiceRow(store, key, value);
              tx.put(scope(store), key, value);
            });
          },
          delete(store, key) {
            return promiseFrom(() => {
              tx.delete(scope(store), key);
            });
          },
          clear(store) {
            return promiseFrom(() => {
              tx.clear(scope(store));
            });
          },
          entries(store, prefix) {
            return promiseFrom(() => {
              const rows = tx.entries(scope(store));
              return prefix ? rows.filter(([key]) => key.startsWith(prefix)) : rows;
            });
          },
        });
      });
    },
    dispose: () => records.disposeAsync(),
  };
}

/** The bytes of a `data:` URL (RFC 2397): base64 or percent-encoded. */
export function decodeDataUrl(url: string): Uint8Array {
  const comma = url.indexOf(",");
  if (comma < 0) throw new Error("Malformed data: URL");
  const header = url.slice(5, comma);
  const payload = url.slice(comma + 1);
  if (/;base64$/i.test(header)) return new Uint8Array(Buffer.from(payload, "base64"));
  return new TextEncoder().encode(decodeURIComponent(payload));
}

export function checkoutAssets(
  repository: string,
  request: (url: string, init?: { signal?: AbortSignal }) => Promise<Response> = fetch,
  profile?: string,
) {
  const root = resolve(repository);
  const localMedia = profile ? nativeLocalMedia(profile) : null;
  return {
    async read(path: string, signal?: AbortSignal) {
      if (signal?.aborted) throw signal.reason;
      // A data: URL carries its own bytes (an inline SVG icon, a generated
      // thumbnail): decode it, as a browser would, instead of refusing it.
      if (path.startsWith("data:")) return decodeDataUrl(path);
      // A remote image (a catalog's thumbnail) is fetched, as the browser's
      // <img> would load it. Only http(s); any other scheme is refused below.
      if (/^https?:\/\//i.test(path)) {
        const local = await localMedia?.read(path, signal);
        if (local) return local;
        const response = await request(path, { signal });
        if (!response.ok)
          throw new Error(`Asset fetch failed (${String(response.status)}): ${path}`);
        return new Uint8Array(await response.arrayBuffer());
      }
      // Bundled app icons use import.meta.url, which is a file: URL in the
      // native Bun host. Resolve it as an absolute file, then apply the same
      // checkout containment check as checkout-relative assets.
      const clean = path.startsWith("/") ? path.slice(1) : path;
      const file = path.startsWith("file:") ? fileURLToPath(path) : resolve(root, clean),
        relation = relative(root, file);
      if (
        relation === ".." ||
        relation.startsWith(".." + sep) ||
        (/^\w+:/.test(path) && !path.startsWith("file:"))
      )
        throw new Error(`Asset is outside checkout: ${path}`);
      return new Uint8Array(await readFile(file, { signal }));
    },
  };
}

/** Bun's structured serialization preserves nested identity preferences and byte
 * views. The format is explicit in each row; no JSON coercion of the secret key. */
export function createNativeIdentity(directory: string): IdentityPersistence & { dispose(): void } {
  const records = createRecordStore<unknown>({
    path: resolve(directory, "yore-identity.sqlite3"),
    table: "records",
    valueType: "BLOB",
    encoding: "bun-v8-serialize-v1",
    name: "Native identity persistence",
    encode: serialize,
    decode(value): unknown {
      if (!(value instanceof Uint8Array))
        throw new TypeError("Native serialized record is not binary");
      return deserialize(value);
    },
  });
  function read(key: string): unknown {
    return records.transaction("readonly", (tx) => tx.get([], key));
  }
  function write(key: string, record: unknown): void {
    records.transaction("readwrite", (tx) => {
      tx.put([], key, record);
    });
  }
  return {
    getIdentity() {
      return promiseFrom(() => {
        return read("identity") as IdentityRecord | null;
      });
    },
    setIdentity(record) {
      return promiseFrom(() => {
        write("identity", record);
      });
    },
    readNeighborIdentity() {
      return promiseFrom(() => {
        return read("neighbors") as NetFsIdentity | null;
      });
    },
    writeNeighborIdentity(record) {
      return promiseFrom(() => {
        write("neighbors", record);
      });
    },
    dispose: () => {
      records.dispose();
    },
  };
}

/** Creates only renderer/input/window capabilities. The shared shell bootstrap
 * owns application policy and calls startDesktop; no shell features live here.
 * Call after binding storage and identity, before importing shared startup. */
export interface NativeTrace {
  kind: string;
  time: number;
  [key: string]: string | number | boolean;
}

/** Decode a remote PNG through the native Skia surface API, owning both
 * temporary resources until the RGBA copy has been read. */
export function decodeNativeDesktopPng(
  kit: ReturnType<typeof createNativeSkia>["kit"],
  bytes: Uint8Array,
  width: number,
  height: number,
): { width: number; height: number; data: Uint8ClampedArray } {
  const image = kit.MakeImageFromEncoded(bytes);
  if (!image) throw new Error("Remote PNG cannot be decoded");
  try {
    if (image.width() !== width || image.height() !== height)
      throw new Error("Remote frame size mismatch");
    const surface = kit.MakeSurface(width, height);
    if (!surface) throw new Error("Remote PNG cannot allocate a decode surface");
    try {
      const canvas = surface.getCanvas();
      canvas.drawImage(image, 0, 0);
      const pixels = canvas.readPixels(0, 0, {
        width,
        height,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      });
      if (!(pixels instanceof Uint8Array)) throw new Error("Remote PNG has no pixels");
      return { width, height, data: new Uint8ClampedArray(pixels) };
    } finally {
      surface.dispose();
    }
  } finally {
    image.delete();
  }
}

/** Encode the captured CPU pixels only when a PNG keyframe is needed, after
 * tile comparison has released the presented Metal drawable. */
function encodeNativeDesktopPng(
  kit: ReturnType<typeof createNativeSkia>["kit"],
  pixels: { width: number; height: number; data: Uint8Array },
): Uint8Array {
  const surface = kit.MakeSurface(pixels.width, pixels.height);
  if (!surface) throw new Error("Native desktop PNG cannot allocate a raster surface");
  try {
    if (!surface.getCanvas().writePixels(pixels.data, pixels.width, pixels.height, 0, 0))
      throw new Error("Native desktop PNG cannot copy frame pixels");
    const image = surface.makeImageSnapshot();
    try {
      const bytes = image.encodeToBytes();
      if (!bytes) throw new Error("Native desktop PNG encoding failed");
      return bytes;
    } finally {
      image.delete();
    }
  } finally {
    surface.dispose();
  }
}

export async function createNativeRenderer(options: {
  trace?: (record: NativeTrace) => void;
  library: string;
  repository: string;
  /** Share the profile's asset lookup with audio when a full desktop starts. */
  assets?: ReturnType<typeof checkoutAssets>;
  width?: number;
  height?: number;
  preferences:
    | UiEnvironmentServices["preferences"]
    | ((window: NativeSkiaWindow) => UiEnvironmentServices["preferences"]);
  links: UiEnvironmentServices["links"];
  /** Verified ANGLE libraries; enables worker WebGL canvases. */
  angleDirectory?: string;
  /** Save every print to this PDF path instead of showing the print panel
   *  (tests: there is no one to answer the panel). */
  printDestination?: string;
  /** Draw into a CPU raster with no window, input injected by a script and
   *  frames handed to whoever records them (scripts/native/headless-window.ts). */
  headless?: { readonly scale?: number };
}) {
  const [binding, desktop, textModule, clockModule, keyboardModule, fontModule] = await Promise.all(
    [
      import("../../sdk/platform/native/skia/ffi.ts"),
      import("../../sdk/platform/renderer/skia-desktop-environment.ts"),
      import("../../sdk/platform/renderer/skia-text.ts"),
      import("../../sdk/platform/ui-scheduler.ts"),
      import("../../sdk/platform/ui-keyboard.ts"),
      import("../../sdk/platform/font-assets.ts"),
    ],
  );
  const cleanups: Array<() => void | Promise<void>> = [];
  clearNativeGamepads();
  cleanups.push(clearNativeGamepads);
  cleanups.push(bindGamepadHost(nativeGamepadHost));
  let retryGeometryFrame = false;
  // The host had no drawable for a present: its surface holds the frame but
  // the screen does not show it. An idle desktop draws no next frame, so
  // retryFrame presents it again (drawNow) until one is shown, backing off
  // while presents keep finding none (an occluded window that is not hidden).
  // The wait doubles to PRESENT_RETRY_MAX_MS, so a window un-occluded while
  // backed off can wait up to 250 ms before its retry shows the frame.
  let unshownFrame = false;
  const presentRetry = createPresentRetryBackoff({
    initialMs: NATIVE_PUMP_INTERVAL_MS,
    maxMs: PRESENT_RETRY_MAX_MS,
  });
  // The GPU device was lost (the Skia context is abandoned): no frame can be
  // drawn again until the desktop is relaunched. Frames are unavailable, the
  // environment's own path for a missing drawable, so it does not dispose
  // itself; this says why the screen stopped changing, once.
  let deviceLost = false;
  const noteDeviceLost = (error: unknown) => {
    unshownFrame = false;
    if (deviceLost) return;
    deviceLost = true;
    console.error("[native-gpu] the GPU device was lost; frames stay unavailable", error);
  };
  let captureRequested = false;
  let capturedPng: Uint8Array | null = null;
  const readCapturedPng = (): Uint8Array | null => capturedPng;
  let capturePixelsRequested = false;
  let capturedPixels: { width: number; height: number; data: Uint8Array } | null = null;
  const readCapturedPixels = () => capturedPixels;
  const remotePaintListeners = new Set<() => void>();
  let disposing: Promise<void> | null = null;
  const dispose = (): Promise<void> => {
    if (disposing) return disposing;
    const operation = (async () => {
      const failures: unknown[] = [];
      for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
          const pending = cleanups[i]();
          if (pending) await pending;
          cleanups.splice(i, 1);
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length) throw new AggregateError(failures, "Native renderer cleanup failed");
    })();
    disposing = operation;
    void operation.then(
      () => {
        disposing = null;
      },
      () => {
        disposing = null;
      },
    );
    return operation;
  };
  try {
    const assets = options.assets ?? checkoutAssets(options.repository);
    const fonts = await fontModule.loadCoreFontAssets(async (path) => {
      const bytes = await assets.read(path);
      return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
    });
    const trace = options.trace;
    const native = binding.createNativeSkia(
      options.library,
      trace
        ? (operation, duration) => {
            trace({
              kind: "native-operation",
              time: performance.now(),
              operation,
              duration,
            });
          }
        : undefined,
      { systemFontFallback: true },
    );
    cleanups.push(() => {
      native.dispose();
    });
    const headless = options.headless
      ? (await import("./headless-window.ts")).createHeadlessWindow(
          native.kit,
          options.width ?? 1024,
          options.height ?? 720,
          options.headless.scale,
        )
      : null;
    const window: NativeSkiaWindow =
      headless ?? native.createWindow(options.width ?? 1024, options.height ?? 720);
    if (headless)
      cleanups.push(() => {
        headless.dispose();
      });
    let pointerLockOwner: {
      id: number;
      changed: (locked: boolean) => void;
      remote?: boolean;
    } | null = null;
    const releasePointerLock = (): boolean => {
      const owner = pointerLockOwner;
      if (!owner) return false;
      pointerLockOwner = null;
      try {
        if (owner.remote) remoteDesktopPointerLockDelegate()?.exit();
        else window.relativeMouse(false);
      } finally {
        owner.changed(false);
      }
      return true;
    };
    cleanups.push(
      onRemoteDesktopControlChange((active) => {
        if (active) releasePointerLock();
        else if (pointerLockOwner?.remote) releasePointerLock();
      }),
    );
    const pointerLockHost: SkiaPointerLockHost = {
      request(id, changed) {
        if (remoteDesktopControlActive()) {
          const delegate = remoteDesktopPointerLockDelegate();
          if (delegate) {
            if (pointerLockOwner && !pointerLockOwner.remote) releasePointerLock();
            else if (pointerLockOwner && pointerLockOwner.id !== id)
              pointerLockOwner.changed(false);
            pointerLockOwner = { id, changed, remote: true };
            delegate.request((locked) => {
              if (pointerLockOwner?.id !== id || !pointerLockOwner.remote) return;
              if (!locked) pointerLockOwner = null;
              changed(locked);
            });
            return;
          }
          const alreadyOwned = pointerLockOwner?.id === id;
          releasePointerLock();
          if (!alreadyOwned) changed(false);
          return;
        }
        if (pointerLockOwner?.id === id) {
          pointerLockOwner.changed = changed;
          changed(true);
          return;
        }
        releasePointerLock();
        try {
          window.relativeMouse(true);
        } catch {
          changed(false);
          return;
        }
        pointerLockOwner = { id, changed };
        changed(true);
      },
      exit(id) {
        if (pointerLockOwner?.id === id) releasePointerLock();
      },
    };
    cleanups.push(() => {
      releasePointerLock();
    });
    const scheduler = new clockModule.ManualUiScheduler();
    cleanups.push(() => {
      scheduler.dispose();
    });
    const keyboard = new keyboardModule.UiKeyboard();
    cleanups.push(() => {
      keyboard.dispose();
    });
    const text = new textModule.SkiaText(native.kit, fonts);
    cleanups.push(async () => {
      await text.layoutsSettled();
      text.dispose();
    });
    const { createNativePixelWorkerSurfaces } =
      await import("../../sdk/platform/native/pixels/worker-surfaces.ts");
    const pixelSurfaces = createNativePixelWorkerSurfaces(native.kit);
    cleanups.push(() => {
      pixelSurfaces.dispose();
    });
    let workerSurfaces: SkiaWorkerSurfaces = pixelSurfaces;
    // Worker WebGL shares the SDL window's GPU context: a headless desktop
    // has none, so its canvases are all pixel surfaces.
    if (options.angleDirectory && !headless) {
      const { createNativeWorkerSurfaces } =
        await import("../../sdk/platform/native/webgl/worker-surfaces.ts");
      const surfaces = createNativeWorkerSurfaces({
        library: options.library,
        angleDirectory: options.angleDirectory,
        window,
      });
      workerSurfaces = {
        open(width, height, context, onFrame) {
          return context === "webgl" || context === "webgl2"
            ? surfaces.open(width, height, context, onFrame)
            : pixelSurfaces.open(width, height, context, onFrame);
        },
      };
      cleanups.push(() => {
        surfaces.dispose();
      });
    }
    // Shortcut hints spell keys for this keyboard ("⇧⌘Z"), as the browser
    // shell does at boot (shell/main.ts): the native desktop runs on a Mac.
    (await import("../../sdk/gui/shortcuts.ts")).setShortcutPlatform("mac");
    const { createAudioMedia } = await import("../../sdk/platform/media.ts");
    // The output-damage kill switch: YORE_SKIA_OUTPUT_DAMAGE=0 draws every
    // frame in full (read per frame, like the browser's storage key);
    // YORE_SKIA_OPAQUE_REGIONS=0 composes roots under opaque windows too.
    const { bindOutputDamageSwitch, bindOpaqueRegionsSwitch } =
      await import("../../sdk/platform/renderer/output-damage-debug.ts");
    cleanups.push(bindOutputDamageSwitch(() => process.env.YORE_SKIA_OUTPUT_DAMAGE === "0"));
    cleanups.push(bindOpaqueRegionsSwitch(() => process.env.YORE_SKIA_OPAQUE_REGIONS === "0"));
    // YORE_SKIA_FLUSH_DEBUG=1 turns on the layout-flush watch.
    const { bindFlushDebugSwitch } =
      await import("../../sdk/platform/renderer/skia-flush-debug.ts");
    cleanups.push(bindFlushDebugSwitch(() => process.env.YORE_SKIA_FLUSH_DEBUG === "1"));
    // YORE_SKIA_LAYOUT_VERIFY=1 checks every layout flush against a full one.
    const { bindLayoutVerifySwitch } =
      await import("../../sdk/platform/renderer/skia-layout-verify.ts");
    cleanups.push(bindLayoutVerifySwitch(() => process.env.YORE_SKIA_LAYOUT_VERIFY === "1"));
    const host = await desktop.createSkiaDesktopEnvironment({
      kit: native.kit,
      pictureContext: native.kit,
      // Window effects draw effect meshes, which need a GPU surface; a
      // headless raster has none, so it offers none.
      ...(headless ? {} : { effects: native.effects }),
      workerSurfaces,
      pointerLockHost,
      audioMedia: createAudioMedia,
      editingHost: {
        keyboardPlatform: "mac",
        readClipboard: () => window.readClipboardText(),
        writeClipboard: (text) => window.writeClipboardText(text),
        readClipboardHtml: () => window.readClipboardHtml(),
        writeClipboardRich: (text, html) => window.writeClipboardRich(text, html),
        textInput: (rect, active) => {
          window.textInput(rect, active);
        },
      },
      // Print shows the macOS print panel as a sheet on the desktop window.
      // A failure to make the document or to print it is reported here; a
      // cancelled panel is not a failure.
      async printDocument(pdf, print) {
        try {
          window.printPdf(await pdf, {
            title: print.title ?? "",
            landscape: print.orientation === "landscape",
            destination: options.printDestination,
          });
          while (window.printStatus() === "pending") await Bun.sleep(50);
        } catch (error) {
          console.error("[print] failed:", error);
          notify(`Couldn't print: ${error instanceof Error ? error.message : String(error)}`, {
            title: "Print",
          });
        }
      },
      text: { ownership: "supplied", value: text },
      services: {
        ownership: "supplied",
        value: {
          textInput: true,
          preferences:
            typeof options.preferences === "function"
              ? options.preferences(window)
              : options.preferences,
          links: options.links,
          assets,
          scheduler,
          keyboard: { push: keyboard.push, pushRoute: keyboard.pushRoute },
          pointerAction: desktopPointerActionService(),
          fonts: {
            ready(families) {
              return promiseFrom(() => {
                fontModule.requireNativeFontRoles(fonts, families);
              });
            },
          },
        },
      },
      presentation: {
        geometry: window.poll().geometry,
        acquireFrame(geometry) {
          const begin = performance.now();
          retryGeometryFrame = false;
          let frame;
          try {
            frame = window.acquireFrame(geometry);
          } catch (error) {
            if (error instanceof binding.NativeSkiaDeviceLost) {
              noteDeviceLost(error);
              return null;
            }
            if (!(error instanceof binding.NativeSkiaGeometryChanged)) throw error;
            retryGeometryFrame = true;
            return null;
          }
          options.trace?.({
            kind: "frame-acquired",
            time: performance.now(),
            frame: frame.id,
            duration: performance.now() - begin,
          });
          return {
            surface: frame.surface,
            bufferAge: frame.bufferAge,
            present(damage) {
              const now = performance.now();
              options.trace?.({ kind: "paint-complete", time: now, frame: frame.id });
              if (captureRequested) {
                if (capturePixelsRequested) {
                  const width = frame.surface.width();
                  const height = frame.surface.height();
                  const readbackStarted = performance.now();
                  const data = frame.surface.getCanvas().readPixels(0, 0, {
                    width,
                    height,
                    colorType: native.kit.ColorType.RGBA_8888,
                    alphaType: native.kit.AlphaType.Unpremul,
                    colorSpace: native.kit.ColorSpace.SRGB,
                  });
                  if (!(data instanceof Uint8Array))
                    throw new Error("Native desktop frame readback failed");
                  options.trace?.({
                    kind: "remote-capture-readback",
                    time: performance.now(),
                    duration: performance.now() - readbackStarted,
                    width,
                    height,
                  });
                  capturedPixels = { width, height, data };
                } else {
                  const snapshot = frame.surface.makeImageSnapshot();
                  try {
                    capturedPng = snapshot.encodeToBytes();
                    if (!capturedPng) throw new Error("Native screenshot encoding failed");
                  } finally {
                    snapshot.delete();
                  }
                }
              }
              let shown: boolean;
              try {
                shown = frame.present(damage);
                unshownFrame = !shown;
                if (shown) presentRetry.shown();
                else presentRetry.skipped(performance.now());
              } catch (error) {
                if (error instanceof binding.NativeSkiaDeviceLost) {
                  noteDeviceLost(error);
                  capturedPng = null;
                  capturedPixels = null;
                  return;
                }
                if (!(error instanceof binding.NativeSkiaGeometryChanged)) throw error;
                retryGeometryFrame = true;
                capturedPng = null;
                capturedPixels = null;
                return;
              }
              if (shown && !captureRequested)
                for (const listener of remotePaintListeners) listener();
              options.trace?.({
                kind: "frame-submitted",
                time: performance.now(),
                frame: frame.id,
                duration: performance.now() - now,
              });
            },
            release() {
              frame.release();
              {
                options.trace?.({
                  kind: "frame-released",
                  time: performance.now(),
                  frame: frame.id,
                });
              }
            },
          };
        },
      },
    });
    cleanups.push(async () => {
      const failures: unknown[] = [];
      try {
        host.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        await host.environment.retirement.settled();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "Native host retirement failed");
    });
    const accessibility = createNativeTextAccessibility(host.renderer, window);
    cleanups.push(() => {
      accessibility.dispose();
    });
    // The desktop's one window shows every visible root.
    const accessibilityTree = createNativeAccessibilityTree(
      {
        roots: () => skiaAccessibleDesktop(host),
        revision: () => skiaAccessibleDesktopRevision(host),
        frame: (root, widget) => skiaAccessibleFrame(host, root, widget),
        action: (root, widget, action) => {
          skiaAccessibleAction(host, root, widget, action);
        },
      },
      window,
    );
    cleanups.push(() => {
      accessibilityTree.dispose();
    });
    return {
      accessibility,
      accessibilityTree,
      host,
      // Acquisition can pump a newer OS resize than the desktop has seen.
      // Retry after the next pump publishes geometry, even if it did not change
      // (a drawable may briefly retain its previous dimensions). Also show a
      // frame whose present found no drawable, once the window is visible: an
      // idle desktop draws no next frame (and a hidden window has none to give).
      // Those retries back off (presentRetry); a geometry retry does not.
      retryFrame() {
        const status = window.poll();
        const unshown = unshownFrame && !status.hidden && presentRetry.due(performance.now());
        if ((retryGeometryFrame || unshown) && status.inFlight < 2) host.drawNow();
      },
      window,
      /** The headless window's controls, or null on a real window. */
      headless,
      /** An SVG document in the renderer's fonts (a recorder's cursor). */
      makeSvg: (bytes: Uint8Array) => text.makeSvg(bytes),
      workerSurfaces,
      scheduler,
      keyboard,
      native,
      releasePointerLock,
      pointerLocked: () => pointerLockOwner !== null,
      dispose,
      onRemotePaint(listener: () => void): () => void {
        remotePaintListeners.add(listener);
        return () => remotePaintListeners.delete(listener);
      },
      /** Explicit diagnostic export only. Normal frames never read GPU pixels. */
      screenshot(): Uint8Array {
        if (captureRequested) throw new Error("Native screenshot is already in progress");
        captureRequested = true;
        capturePixelsRequested = false;
        capturedPng = null;
        try {
          host.drawNow();
          const png = readCapturedPng();
          if (!png) throw new Error("Native screenshot did not acquire a frame");
          return png;
        } finally {
          captureRequested = false;
          capturedPng = null;
        }
      },
      screenshotPixels(): { width: number; height: number; data: Uint8Array } {
        if (captureRequested) throw new Error("Native screenshot is already in progress");
        captureRequested = true;
        capturePixelsRequested = true;
        capturedPixels = null;
        try {
          const drawStarted = performance.now();
          host.drawNow();
          options.trace?.({
            kind: "remote-capture-draw",
            time: performance.now(),
            duration: performance.now() - drawStarted,
          });
          const pixels = readCapturedPixels();
          if (!pixels) throw new Error("Native screenshot did not acquire pixels");
          return pixels;
        } finally {
          captureRequested = false;
          capturePixelsRequested = false;
          capturedPixels = null;
        }
      },
    };
  } catch (initializationError) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError(
        [initializationError, cleanupError],
        "Native renderer initialization and rollback failed",
      );
    }
    throw initializationError;
  }
}

/** Exact retained control geometry, shared by native display capabilities and
 * diagnostics. No DOM selector approximation or cached rectangles. */
export function nativeControlBounds(
  host: SkiaDesktopEnvironment,
  id: string,
): ControlBounds | null {
  return skiaControlBounds(host, id);
}

export async function startNativeDesktop(options: {
  trace?: (record: NativeTrace) => void;
  library: string;
  profile: string;
  repository?: string;
  width?: number;
  height?: number;
  bootUser?: string;
  loggedOut?: boolean;
  /** Pin the appearance instead of following macOS (dark mode, reduced
   * motion): renderer parity captures compare against a light browser. */
  osPreferences?: { dark: boolean; reducedMotion: boolean };
  onSessionEnd?: (action: SessionAction) => void | Promise<void>;
  /** Save every print to this PDF path instead of showing the print panel. */
  printDestination?: string;
  /** The WebRTC library (build-rtc.mjs); default YORE_RTC_LIBRARY or the
   *  build's cache. Without it YoreNet is unavailable. */
  rtcLibrary?: string;
  /** No window: see createNativeRenderer. Audio goes to SDL's dummy driver
   *  and the pointer cursor is a value the recorder draws. */
  headless?: { readonly scale?: number };
}) {
  const repository = options.repository ?? fileURLToPath(new URL("../../", import.meta.url));
  await mkdir(options.profile, { recursive: true, mode: 0o700 });
  const cleanups: Array<() => void | Promise<void>> = [];
  const suspendListeners = new Set<() => void>();
  const lifetime = createNativeDesktopLifetime(cleanups, suspendListeners);
  const { closed } = lifetime;
  const bootAbort = new AbortController();
  const dispose = () => {
    bootAbort.abort();
    return lifetime.dispose();
  };
  try {
    const webAssets = checkoutAssets(repository);
    cleanups.push(bindWebDocumentHost(createNativeWebDocumentHost((path) => webAssets.read(path))));
    const storage = createNativeStorage(options.profile);
    cleanups.push(() => {
      storage.dispose();
    });
    cleanups.push(bindWorkerHost(nativeWorkerHost));
    cleanups.push(bindMeshHost(createMeshHost));
    if (!hasDesktopWorkerFactories())
      cleanups.push(bindDesktopWorkerFactories(nativeWorkerFactories));
    // Bun's own WebAssembly; a scriptc build binds Wasmtime (sdk/platform/wasm.ts).
    // A test realm bound it already (its preload), and keeps that binding.
    if (!hasWasmHost()) cleanups.push(bindWasmHost(engineWasmHost));
    if (!hasCompressionHost()) cleanups.push(bindCompressionHost(streamCompressionHost));
    if (!hasPdfExportHost()) cleanups.push(bindPdfExportHost(jsPdfExportHost));
    if (!hasGeneratedBindingsSource())
      cleanups.push(bindGeneratedBindingsSource(fullGeneratedBindings));
    if (!hasProgramDiscInstaller()) cleanups.push(bindProgramDiscInstaller(packageDiscInstaller));
    const [{ bindPdfEngine }, { createPdfKitEngine }] = await Promise.all([
      import("../../sdk/platform/pdf.ts"),
      import("../../sdk/platform/native/pdfkit/engine.ts"),
    ]);
    const pdf = createPdfKitEngine(options.library, {
      debug: process.env["YORE_PDFKIT_DEBUG"] === "1",
    });
    cleanups.push(bindPdfEngine(pdf.engine));
    cleanups.push(() => pdf.dispose());
    const [{ bindCameraHost }, { createNativeCameraHost }] = await Promise.all([
      import("../../sdk/platform/camera.ts"),
      import("../../sdk/platform/native/camera.ts"),
    ]);
    cleanups.push(bindCameraHost(createNativeCameraHost(options.library)));
    const { bindStorageHost } = await import("../../sdk/platform/storage-host.ts");
    cleanups.push(bindStorageHost(storage));
    const { bindStoragePersistence, nativeStoragePersistence } =
      await import("../../sdk/system/storage.ts");
    cleanups.push(bindStoragePersistence(nativeStoragePersistence));
    const [{ bindDiskJournalHost }, { createNativeDiskJournal }] = await Promise.all([
      import("../../sdk/platform/disk-journal-host.ts"),
      import("./disk-journal.ts"),
    ]);
    cleanups.push(bindDiskJournalHost(createNativeDiskJournal(options.profile)));
    const serviceStorage = createNativeServiceStorage(options.profile);
    cleanups.push(() => serviceStorage.dispose());
    const { bindServiceStorageHost } = await import("../../sdk/platform/service-storage-host.ts");
    cleanups.push(bindServiceStorageHost(serviceStorage));
    const [{ NativeNdkCache }, { bindNativeNostrCache }] = await Promise.all([
      import("./ndk-cache.ts"),
      import("../../sdk/platform/nostr-cache-host.ts"),
    ]);
    const nostrCache = new NativeNdkCache(options.profile);
    cleanups.push(() => {
      nostrCache.close();
    });
    cleanups.push(bindNativeNostrCache(nostrCache));
    const { disposeNostrSession } = await import("../../sdk/system/nostr/internal/ensure.ts");
    cleanups.push(disposeNostrSession);
    const identity = createNativeIdentity(options.profile);
    cleanups.push(() => {
      identity.dispose();
    });
    const { bindIdentityPersistence } =
      await import("../../sdk/system/identity/internal/identity-persistence.ts");
    cleanups.push(bindIdentityPersistence(identity));
    const [
      { APP_TABLE },
      { SHIPPED_WRAP_PROJECTS },
      { createNativeVfs },
      { applicationVfs },
      { bindFileSystem },
      { defaultLiveWriterRegistry },
    ] = await Promise.all([
      import("../../shell/app-table.ts"),
      import("../../shell/bundled-wap-catalog.ts"),
      import("../../sdk/system/apps/internal/native-app-vfs.ts"),
      import("../../sdk/system/files/internal/vfs-instance.ts"),
      import("../../sdk/system/files/internal/files-binding.ts"),
      import("../../sdk/system/files/internal/open-write.ts"),
    ]);
    const { identityParticipants } =
      await import("../../sdk/system/files/internal/session-participants.ts");
    const files = createNativeVfs({
      rootDirectory: options.profile,
      catalog: APP_TABLE,
      bundledWaps: SHIPPED_WRAP_PROJECTS,
      readBundledBody: (url) => readFile(fileURLToPath(url), "utf8"),
      participants: identityParticipants,
      storageEstimate: () => nativeDiskCapacity(options.profile),
      liveWriters: defaultLiveWriterRegistry(),
    });
    cleanups.push(() => files.dispose());
    await files.init();
    const vfs = applicationVfs(files);
    cleanups.push(bindFileSystem({ ...vfs, invalidate: files.invalidate, mount: files.mount }));
    let preferences!: ReturnType<typeof createAppearancePreferences>;
    const libraryManifest = JSON.parse(
      await readFile(join(dirname(options.library), "manifest.json"), "utf8"),
    ) as { angle?: { cache?: string } };
    let angleDirectory: string | undefined;
    if (libraryManifest.angle?.cache) {
      const { verifyAngleArtifacts } = await import("../../sdk/platform/native/webgl/artifacts.ts");
      angleDirectory = await verifyAngleArtifacts(
        resolve(dirname(options.library), libraryManifest.angle.cache),
      );
    }
    const assets = checkoutAssets(repository, fetch, options.profile);
    const renderer = await createNativeRenderer({
      trace: options.trace,
      library: options.library,
      angleDirectory,
      printDestination: options.printDestination,
      headless: options.headless,
      repository,
      assets,
      width: options.width,
      height: options.height,
      preferences: (window) => {
        preferences = createAppearancePreferences(storage, options.osPreferences ?? window.poll());
        cleanups.push(() => {
          preferences.dispose();
        });
        cleanups.push(bindPreferences(preferences));
        return preferences;
      },
      links: {
        open(href) {
          void import("../../sdk/platform/link-opener.ts")
            .then(({ openLink }) => {
              openLink(href);
            })
            .catch((error: unknown) => {
              console.error("Native link opening failed", error);
            });
        },
      },
    });
    cleanups.push(() => renderer.dispose());
    const { bindHostDirectoryHost } = await import("../../sdk/platform/host-directory.ts");
    const { createNativeHostDirectory } = await import("./host-directory.ts");
    const { createNativeFilePanelHost } =
      await import("../../sdk/platform/native/macos/file-panels.ts");
    const { bindProfileMigrationHost } = await import("../../sdk/system/profile-migration.ts");
    const { createNativeProfileMigrationHost } =
      await import("../../sdk/system/profile-migration/internal/native-host.ts");
    const nativePanels = options.headless ? null : createNativeFilePanelHost(renderer.native.kit);
    const nativeHostDirectory = createNativeHostDirectory(options.profile, {
      pickFolder: nativePanels
        ? async (panelOptions) => {
            const picked = await nativePanels.pick({
              mode: "folder",
              title: panelOptions?.title,
              message: panelOptions?.message,
            });
            return picked?.[0] ?? null;
          }
        : undefined,
    });
    cleanups.push(bindHostDirectoryHost(nativeHostDirectory));
    cleanups.push(bindProfileMigrationHost(createNativeProfileMigrationHost(nativeHostDirectory)));

    const [{ bindPixelEncodingHost }, { createNativePixelEncoding }] = await Promise.all([
      import("../../sdk/platform/pixel-encoding.ts"),
      import("../../sdk/platform/native/pixel-encoding.ts"),
    ]);
    cleanups.push(bindPixelEncodingHost(createNativePixelEncoding(renderer.native.kit)));
    const [{ bindImageScalingHost }, { createNativeImageScaling }] = await Promise.all([
      import("../../sdk/platform/blob.ts"),
      import("../../sdk/platform/native/image-scaling.ts"),
    ]);
    cleanups.push(bindImageScalingHost(createNativeImageScaling(renderer.native.kit)));
    const [{ bindCanvasImageHost }, { createNativeCanvasImageHost }] = await Promise.all([
      import("../../sdk/platform/canvas.ts"),
      import("../../sdk/platform/native/canvas-image-host.ts"),
    ]);
    cleanups.push(bindCanvasImageHost(createNativeCanvasImageHost(renderer.native.kit)));
    const [{ bindDesktopCapture }, { bindDesktopImageDecoder }] = await Promise.all([
      import("../../sdk/platform/desktop-capture.ts"),
      import("../../sdk/platform/desktop-image.ts"),
    ]);
    let originalNativeDisplaySize: { width: number; height: number } | null = null;
    cleanups.push(
      bindDesktopCapture({
        backend: "native-skia",
        available: () => true,
        supportsResize: true,
        resize(width, height) {
          const nextWidth = Math.max(320, Math.min(4096, Math.round(width)));
          const nextHeight = Math.max(240, Math.min(4096, Math.round(height)));
          if (nextWidth * nextHeight > 8 * 1024 * 1024) return false;
          if (!originalNativeDisplaySize) {
            const current = renderer.window.poll().geometry.geometry;
            originalNativeDisplaySize = { width: current.width, height: current.height };
          }
          renderer.window.resize(nextWidth, nextHeight);
          return true;
        },
        resetDisplay() {
          if (!originalNativeDisplaySize) return;
          const { width, height } = originalNativeDisplaySize;
          originalNativeDisplaySize = null;
          renderer.window.resize(width, height);
        },
        onChanged: (listener) => renderer.onRemotePaint(listener),
        async snapshot() {
          // A live Metal window can still have its preceding frames in flight
          // when a Remote Desktop snapshot requests a new presentation.
          // Backpressure is transient; wait for a free frame instead of
          // ending an otherwise healthy sharing session.
          let pixels: { width: number; height: number; data: Uint8Array };
          const deadline = performance.now() + 1000;
          for (;;) {
            try {
              pixels = renderer.screenshotPixels();
              break;
            } catch (error) {
              if (
                !(error instanceof Error) ||
                !error.message.includes("presentation backpressure") ||
                performance.now() >= deadline
              )
                throw error;
              await Bun.sleep(16);
            }
          }
          const frame = renderer.window.poll().geometry;
          if (
            frame.surfacePixels.width !== pixels.width ||
            frame.surfacePixels.height !== pixels.height
          )
            throw new Error("Native desktop geometry changed during capture");
          const copyStarted = performance.now();
          const data = new Uint8ClampedArray(pixels.data);
          options.trace?.({
            kind: "remote-capture-copy",
            time: performance.now(),
            duration: performance.now() - copyStarted,
            bytes: data.byteLength,
          });
          return {
            width: pixels.width,
            height: pixels.height,
            logicalWidth: frame.geometry.width,
            logicalHeight: frame.geometry.height,
            pixels: {
              width: pixels.width,
              height: pixels.height,
              // Tile comparison transfers this buffer to its worker. Keep
              // the readback separately for the occasional PNG keyframe.
              data,
            },
            encodePng: () => promiseFrom(() => encodeNativeDesktopPng(renderer.native.kit, pixels)),
          };
        },
      }),
    );
    cleanups.push(
      bindDesktopImageDecoder({
        decode(bytes, width, height) {
          return promiseFrom(() => {
            return decodeNativeDesktopPng(renderer.native.kit, bytes, width, height);
          });
        },
      }),
    );
    const [{ createSdlAudio }, { bindAudioHost }] = await Promise.all([
      import("../../sdk/platform/native/audio/sdl.ts"),
      import("../../sdk/platform/audio-host.ts"),
    ]);
    const audioManifest = parseSdlBuildManifest(
      await readFile(join(dirname(options.library), "manifest.json"), "utf8"),
    );
    // A headless desktop makes no sound on this machine's speakers.
    if (options.headless) process.env.SDL_AUDIODRIVER ??= "dummy";
    const audio = createSdlAudio(resolve(dirname(options.library), audioManifest.sdl.path));
    cleanups.push(() => {
      audio.dispose();
    });
    const { createSdlCursor } = await import("../../sdk/platform/native/cursor/sdl.ts");
    const { skiaCursorDecoder } = await import("../../sdk/platform/native/cursor/values.ts");
    const kit = renderer.native.kit;
    let headlessCursor: Parameters<ReturnType<typeof createSdlCursor>["apply"]>[0] = null;
    const cursor = renderer.headless
      ? {
          apply(value: typeof headlessCursor) {
            headlessCursor = value;
          },
          dispose() {},
        }
      : createSdlCursor(audioManifest.sdl.path, skiaCursorDecoder(kit));
    cleanups.push(() => {
      cursor.dispose();
    });
    const { loadNativeCursorArtwork, nativeCursorArtwork } =
      await import("../../sdk/platform/native/cursor/artwork.ts");
    const cursorArtwork = await loadNativeCursorArtwork(kit, (file) =>
      readFile(join(repository, "img/cursors/pixelarticons/svg-cursor", file)),
    );
    const cursorScheme = () => (preferences.read().colorScheme === "dark" ? "dark" : "light");
    const defaultCursor = () =>
      nativeCursorArtwork(cursorArtwork, "default", cursorScheme()) ?? "default";
    cursor.apply(defaultCursor());
    cleanups.push(bindAudioHost(audio));
    const [{ bindMidiSynthFactory }, { fluidSynthFactory }] = await Promise.all([
      import("../../sdk/platform/midi-synth.ts"),
      import("../../sdk/platform/vendors/fluid-synth.ts"),
    ]);
    cleanups.push(bindMidiSynthFactory(fluidSynthFactory));
    const [{ bindSpeechAudio }, { createNativeSpeechAudio }] = await Promise.all([
      import("../../sdk/platform/speech.ts"),
      import("../../sdk/platform/native/audio/speech.ts"),
    ]);
    cleanups.push(bindSpeechAudio(() => createNativeSpeechAudio(audio)));
    const [{ bindAlertAnnouncer }, { speechAlertAnnouncer }] = await Promise.all([
      import("../../sdk/system/dialog/internal/alert-announcer.ts"),
      import("../../shell/talking-alerts.ts"),
    ]);
    cleanups.push(bindAlertAnnouncer(speechAlertAnnouncer));
    const [{ bindAudioMedia }, { nativeAudioMedia }] = await Promise.all([
      import("../../sdk/platform/media.ts"),
      import("../../sdk/platform/native/audio/media.ts"),
    ]);
    cleanups.push(bindAudioMedia(nativeAudioMedia(audio, assets)));
    const [{ bindAudioTasks }, { nativeAudioTasks }, { bindAudioAssets }, { nativeAudioAssets }] =
      await Promise.all([
        import("../../sdk/platform/audio-task.ts"),
        import("../../sdk/platform/native/audio/tasks.ts"),
        import("../../sdk/platform/audio-assets.ts"),
        import("../../sdk/platform/native/audio/assets.ts"),
      ]);
    const repositoryUrl = new URL(
      "file://" + repository.replace(/\/+$/, "").split("/").map(encodeURIComponent).join("/") + "/",
    ).href;
    const audioTasks = nativeAudioTasks(audio, repositoryUrl);
    cleanups.push(() => audioTasks.dispose());
    cleanups.push(bindAudioTasks(audioTasks.create));
    const bundleReader = nativeAudioAssets(repositoryUrl);
    cleanups.push(bindAudioAssets(bundleReader));
    const { bindRuntimeBundles } = await import("../../sdk/platform/vendors/runtime-bundle.ts");
    const runtimeBundles = new Map<string, Promise<void>>();
    cleanups.push(
      bindRuntimeBundles((url) => {
        let pending = runtimeBundles.get(url);
        if (!pending) {
          pending = bundleReader(url).then((bytes) => {
            // Execute a repository asset bundle with only window supplied; Node module parameters stay undefined.
            // oxlint-disable-next-line typescript/no-implied-eval
            new Function(
              "window",
              "process",
              "require",
              "module",
              "exports",
              new TextDecoder().decode(bytes),
            ).call(globalThis, globalThis);
          });
          runtimeBundles.set(url, pending);
        }
        return pending;
      }),
    );

    const { restoreAudioPreferences } = await import("../../sdk/system/audio/internal/volume.ts");
    restoreAudioPreferences();
    const [
      { bindLifecycleHost },
      { bindInputObservers },
      { mapSdlShortcutKey, isUnnamedKey },
      { isInputShielded },
      { readLocalStorage },
    ] = await Promise.all([
      import("../../sdk/platform/lifecycle.ts"),
      import("../../sdk/platform/input.ts"),
      import("../../sdk/platform/native/native-sdl-shortcut-key.ts"),
      import("../../shell/screensaver-runner.ts"),
      import("../../sdk/platform/storage.ts"),
    ]);
    const inputObservers = new Set<(input: RawInputSample) => void>();
    const observeInput = (input: RawInputSample) => {
      for (const callback of Array.from(inputObservers))
        if (inputObservers.has(callback)) callback(input);
    };
    const visibilityObservers = new Set<(hidden: boolean) => void>();
    let previousPointer: { x: number; y: number } | null = null;
    let clickDown: { x: number; y: number; moved: boolean } | null = null;
    let hidden = renderer.window.poll().hidden;
    cleanups.push(
      bindLifecycleHost({
        onUnhandledRejection(callback) {
          process.on("unhandledRejection", callback);
          return () => {
            process.off("unhandledRejection", callback);
          };
        },
        isPageHidden: () => hidden,
        onPageHide(callback) {
          suspendListeners.add(callback);
          return () => {
            suspendListeners.delete(callback);
          };
        },
        onVisibilityChange(callback) {
          visibilityObservers.add(callback);
          return () => {
            visibilityObservers.delete(callback);
          };
        },
      }),
    );
    cleanups.push(
      bindInputObservers({
        onInput(callback) {
          inputObservers.add(callback);
          return () => {
            inputObservers.delete(callback);
          };
        },
        // Native has no admitted pointer-lock/exclusive-input surface yet.
        isAppInputCaptured: () => false,
      }),
    );
    const { bindNetworkHost } = await import("../../sdk/platform/network-host.ts");
    const { bindPeerConnectionProvider } = await import("../../sdk/platform/webrtc-host.ts");
    const { createNativeNetwork } = await import("../../sdk/platform/native/network.ts");
    const { nativeRtcLibrary } = await import("./rtc-library.ts");
    const rtc = nativeRtcLibrary(repository, options.rtcLibrary);
    let peerConnection: typeof RTCPeerConnection | null = null;
    if ("path" in rtc)
      peerConnection = (
        await import("../../sdk/platform/native/rtc/peer-connection.ts")
      ).nativePeerConnectionClass(rtc.path);
    else console.warn(`[native-rtc] YoreNet is unavailable: ${rtc.unavailable}`);
    cleanups.push(bindPeerConnectionProvider(() => peerConnection));
    cleanups.push(
      bindNetworkHost(
        createNativeNetwork(
          () =>
            Object.values(networkInterfaces()).some((addresses) =>
              addresses?.some((address) => !address.internal),
            ),
          peerConnection,
        ),
      ),
    );
    const { bindFontsReady } = await import("../../sdk/platform/fonts.ts");
    cleanups.push(
      bindFontsReady(() => renderer.host.environment.services.fonts.ready(["ui", "mono"])),
    );
    const { bindClipboardHost } = await import("../../sdk/platform/clipboard.ts");
    cleanups.push(
      bindClipboardHost({
        readText() {
          return promiseFrom(() => {
            return renderer.window.readClipboardText();
          });
        },
        // A Paste command keeps formatting, as the paste key does.
        readRich() {
          return promiseFrom(() => {
            const text = renderer.window.readClipboardText();
            return text === null ? null : { text, html: renderer.window.readClipboardHtml() ?? "" };
          });
        },
        writeText(text) {
          return promiseFrom(() => {
            return renderer.window.writeClipboardText(text);
          });
        },
        readImage() {
          return promiseFrom(() => {
            return renderer.window.readClipboardImage();
          });
        },
        writeImage(png) {
          return promiseFrom(() => {
            return renderer.window.writeClipboardImage(png);
          });
        },
      }),
    );
    const { bindDisplayHost } = await import("../../sdk/platform/display.ts");
    const resizeSubscriptions = new Set<() => void>();
    const unbindDisplay = bindDisplayHost({
      onWindowResize(callback) {
        const off = renderer.host.environment.services.geometry.subscribe(callback);
        const dispose = () => {
          if (resizeSubscriptions.delete(dispose)) off();
        };
        resizeSubscriptions.add(dispose);
        return dispose;
      },
      controlBounds: (id) => nativeControlBounds(renderer.host, id),
    });
    cleanups.push(() => {
      for (const off of resizeSubscriptions) off();
      unbindDisplay();
    });
    const [
      { createDesktopSession },
      { PLAIN_DESKTOP_PRESENTATION },
      { desktopHostServices },
      { DESKTOP_BACKGROUND_SERVICES },
      { DESKTOP_BOOT_SERVICES },
      { endSession },
      { nativeFaultHost },
    ] = await Promise.all([
      import("./desktop-composition.ts"),
      import("../../shell/platforms/yoreos.ts"),
      import("../../shell/desktop-host-services.ts"),
      import("../../shell/background-services.ts"),
      import("../../shell/boot-services-full.ts"),
      import("../../sdk/platform/session.ts"),
      import("./faults.ts"),
    ]);
    const desktopSession = await createDesktopSession({
      bootServices: DESKTOP_BOOT_SERVICES,
      backgroundServices: DESKTOP_BACKGROUND_SERVICES,
      services: desktopHostServices(),
      bundledWaps: SHIPPED_WRAP_PROJECTS,
      environment: renderer.host.environment,
      vfs,
      platform: {
        isApple: process.platform === "darwin",
        portableLinkBase: "https://yore.computer/",
        filePanels: yoreFilePanelHost,
        faults: nativeFaultHost(() => {
          endSession("restart").catch((error: unknown) => {
            console.error("[native] restart after a crash failed:", error);
          });
        }),
        // A native launch carries no invite link.
        launchLink: () => null,
        desktop: PLAIN_DESKTOP_PRESENTATION,
      },
      onSuspend(callback) {
        suspendListeners.add(callback);
        return () => {
          suspendListeners.delete(callback);
        };
      },
    });
    const { owner } = desktopSession;
    cleanups.push(() => desktopSession.dispose());
    let transition: Promise<void> | null = null;
    const { bindSessionHost, createSessionHost } = await import("../../sdk/platform/session.ts");
    const onSessionEnd = options.onSessionEnd;
    // Profile reset is the launcher's: it erases the profile after this
    // process has closed it, then launches the next session.
    const session = onSessionEnd
      ? createSessionHost({ stop: dispose, reset: async () => {}, restart: onSessionEnd })
      : null;
    cleanups.push(
      bindSessionHost({
        endSession(action) {
          // Refuse before stopping anything: without a launcher there is no
          // next session to hand the desktop to.
          if (!session)
            return Promise.reject(
              new Error("Session restart requires the native desktop launcher"),
            );
          return (transition = session.endSession(action));
        },
      }),
    );
    const { DesktopInputRouter } =
      await import("../../sdk/system/windows/internal/desktop-input-router.ts");
    const router = new DesktopInputRouter(
      renderer.host.inputRoots,
      owner.windows,
      skiaKeyboardIngress(renderer.host, renderer.keyboard),
    );
    cleanups.push(() => {
      router.dispose();
    });
    let exportActive = false;
    const reportTransferError = (error: unknown) => {
      console.error("[native-file-transfer]", error);
      notify(`File transfer failed: ${error instanceof Error ? error.message : String(error)}`);
    };
    renderer.host.renderer.exportFile = (file) => {
      renderer.window.capture(false);
      let accepted: boolean;
      try {
        accepted = renderer.window.exportFiles(file.files);
      } catch (error) {
        renderer.window.capture(true);
        reportTransferError(error);
        return false;
      }
      if (accepted) exportActive = true;
      if (!accepted) {
        renderer.window.capture(true);
        reportTransferError(new Error("The OS could not accept this file export"));
      }
      return accepted;
    };
    cleanups.push(async () => {
      renderer.host.renderer.exportFile = undefined;
      // AppKit owns an accepted drag/promise until cancellation or the actual
      // write callback finishes. Keep its event pump alive while retiring it.
      while (exportActive && renderer.window.fileExportPending()) {
        renderer.window.poll();
        await Bun.sleep(4);
      }
    });
    const externalDrop = createExternalFileDrop({
      mimeOf: (path) => Bun.file(path).type || "application/octet-stream",
      over: (x, y) => renderer.host.renderer.externalFileOver(x, y),
      accept: (x, y) => renderer.host.renderer.acceptExternalFileDrop(x, y),
      cancel: () => {
        renderer.host.renderer.cancelExternalFileDrag();
      },
      onError: reportTransferError,
    });
    cleanups.push(() => externalDrop.dispose());
    let previous = renderer.window.poll();
    let inputFocused = previous.focused;
    let lastTick = performance.now();
    const admission = { current: () => lifetime.active };
    const remotePointers = new Set<number>();
    cleanups.push(
      bindDesktopRemoteInput({
        pointer: (sample) => {
          const pointerId = remoteDesktopPointerId(sample.pointerId);
          remotePointers.add(pointerId);
          return router.pointer(
            {
              ...sample,
              pointerId,
              background: skiaDesktopBackgroundAt(renderer.host, sample.x, sample.y),
            },
            admission,
          );
        },
        wheel: (sample) => router.wheel(sample, admission),
        key: (sample) => {
          router.key(sample, admission, "remote");
        },
        text: (value) => {
          renderer.host.renderer.textInput({ type: "text", text: value, source: "paste" });
        },
        preedit: (value, start, length) => {
          renderer.host.renderer.textInput({ type: "preedit", text: value, start, length });
        },
        cancelComposition: () => {
          renderer.host.renderer.textInput({ type: "cancel-composition" });
        },
        cancel: () => {
          const failures: unknown[] = [];
          for (const id of remotePointers)
            try {
              router.cancelPointer(id);
            } catch (error) {
              failures.push(error);
            }
          remotePointers.clear();
          try {
            router.cancelRemoteKeys();
          } catch (error) {
            failures.push(error);
          }
          try {
            renderer.host.renderer.textInput({ type: "cancel-composition" });
          } catch (error) {
            failures.push(error);
          }
          if (failures.length)
            throw new AggregateError(failures, "Remote input cancellation failed");
        },
      }),
    );
    let buttons = 0;
    let cursorStale = false;
    cleanups.push(
      preferences.subscribe(() => {
        cursorStale = true;
        if (!previousPointer) cursor.apply(defaultCursor());
      }),
    );
    const pump = () => {
      audio.pump();
      const status = renderer.window.poll();
      if (exportActive) {
        try {
          exportActive = renderer.window.fileExportPending();
        } catch (error) {
          exportActive = false;
          reportTransferError(error);
        }
      }
      if (status.revision !== previous.revision)
        router.recoverGeometry(() => {
          renderer.host.updateGeometry(status.geometry);
        });
      preferences.updateOs(options.osPreferences ?? status);
      if (status.hidden !== hidden) {
        hidden = status.hidden;
        for (const callback of visibilityObservers) callback(hidden);
      }
      const presented = status.presentedFrame !== previous.presentedFrame;
      if (presented)
        options.trace?.({
          kind: "frame-presented",
          time: performance.now(),
          frame: status.presentedFrame,
          nativeTime: status.presentedAt,
        });
      previous = status;
      const editingTarget = inputFocused ? renderer.host.renderer.editingTarget() : null;
      renderer.window.textInput(editingTarget?.caret ?? null, editingTarget !== null);
      renderer.accessibility.update(inputFocused);
      renderer.accessibilityTree.update();
      for (const { values: v, text } of renderer.window.events()) {
        const eventValue = (index: number): number =>
          requiredValue(v[index], `native event slot ${String(index)}`);
        const kind = eventValue(0);
        if (kind >= 22 && kind <= 25) {
          nativeGamepadEvent(
            kind === 22 ? "added" : kind === 23 ? "removed" : kind === 24 ? "button" : "axis",
            eventValue(2),
            eventValue(3),
            eventValue(4),
          );
          continue;
        }
        if (kind === 20 || kind === 21) {
          renderer.accessibilityTree.event(kind, eventValue(1), eventValue(2));
          continue;
        }
        if (kind === 17 || kind === 18 || kind === 19) {
          if (inputFocused) renderer.accessibility.event(v, text);
          continue;
        }
        if ((kind >= 13 && kind <= 16) || kind === 26 || kind === 27) {
          externalDrop.event(kind, eventValue(2), eventValue(3), text, eventValue(4));
          continue;
        }
        options.trace?.({
          kind: "input-received",
          time: performance.now(),
          event: kind,
          nativeTime: eventValue(1),
          nativeNow: status.nativeNow,
          x: eventValue(2),
          y: eventValue(3),
        });
        const dispatchBegin = performance.now();
        if (kind === 1) {
          void dispose().catch(console.error);
          return;
        }
        if (kind === 10) {
          renderer.releasePointerLock();
          inputFocused = false;
          renderer.host.renderer.textInput({ type: "focus", focused: false });
          renderer.window.textInput(null);
          renderer.accessibility.update(false);
          externalDrop.cancel();
          if (buttons && previousPointer)
            observeInput({
              type: "pointer",
              movementX: 0,
              movementY: 0,
              sample: {
                phase: "cancel",
                button: -1,
                buttons: 0,
                pointerId: 1,
                pointerType: "mouse",
                detail: 0,
                ...previousPointer,
                overChrome: false,
                shift: false,
                ctrl: false,
                alt: false,
                meta: false,
              },
            });
          if (buttons && previousPointer)
            observeInput({
              type: "mouse-pointer",
              movementX: 0,
              movementY: 0,
              sample: {
                phase: "cancel",
                button: -1,
                buttons: 0,
                pointerId: 1,
                pointerType: "mouse",
                detail: 0,
                ...previousPointer,
                overChrome: false,
                shift: false,
                ctrl: false,
                alt: false,
                meta: false,
              },
            });
          if (previousPointer)
            observeInput({
              type: "pointer",
              movementX: 0,
              movementY: 0,
              sample: {
                phase: "leave",
                button: -1,
                buttons: 0,
                pointerId: 1,
                pointerType: "mouse",
                detail: 0,
                ...previousPointer,
                overChrome: false,
                shift: false,
                ctrl: false,
                alt: false,
                meta: false,
              },
            });
          observeInput({ type: "blur" });
          router.recoverGeometry(() => {});
          buttons = 0;
          clickDown = null;
          continue;
        }
        if (kind === 11) {
          inputFocused = true;
          renderer.host.renderer.textInput({ type: "focus", focused: true });
          continue;
        }
        if (kind >= 2 && kind <= 4) {
          const button = eventValue(4) === 3 ? 2 : eventValue(4) === 2 ? 1 : 0;
          const bit = button === 1 ? 4 : button === 2 ? 2 : 1;
          if (kind === 2)
            buttons = (eventValue(5) & 1) | ((eventValue(5) & 2) << 1) | ((eventValue(5) & 4) >> 1);
          if (kind === 3) buttons |= bit;
          if (kind === 4) buttons &= ~bit;
          const at = { x: eventValue(2), y: eventValue(3) };
          if (kind === 3 && button === 0) clickDown = { ...at, moved: false };
          if (
            kind === 2 &&
            clickDown &&
            Math.abs(at.x - clickDown.x) + Math.abs(at.y - clickDown.y) > 4
          )
            clickDown.moved = true;
          const pointerInput: RawInputSample = {
            type: "pointer",
            movementX: kind === 2 ? eventValue(6) : 0,
            movementY: kind === 2 ? eventValue(7) : 0,
            sample: {
              phase: kind === 2 ? "move" : kind === 3 ? "down" : "up",
              ...at,
              button: kind === 2 ? -1 : button,
              buttons,
              pointerId: 1,
              pointerType: "mouse",
              detail: 0,
              overChrome: !skiaDesktopBackgroundAt(renderer.host, at.x, at.y),
              ...nativeShortcutModifiers(eventValue(8)),
            },
          };
          observeInput(pointerInput);
          observeInput({ ...pointerInput, type: "mouse-pointer" });
          let clickConsumed = false;
          const wasClickConsumed = () => clickConsumed;
          if (
            kind === 4 &&
            button === 0 &&
            clickDown &&
            !clickDown.moved &&
            Math.abs(at.x - clickDown.x) + Math.abs(at.y - clickDown.y) <= 4
          ) {
            observeInput({
              type: "pointer",
              movementX: 0,
              movementY: 0,
              sample: { ...pointerInput.sample, phase: "click", detail: 1 },
              consume() {
                clickConsumed = true;
              },
            });
          }
          if (kind === 4 && button === 0) clickDown = null;
          previousPointer = at;
          cursorStale = true;
          // The raw observer may have just dismissed the saver. Do not also
          // deliver its waking press, release or motion to the restored UI.
          if (isInputShielded()) {
            router.cancelPointer(1);
            if (kind === 4 && buttons === 0) renderer.window.capture(false);
            continue;
          }
          let capture: "confirmed" | "refused" | undefined;
          if (kind === 3) {
            try {
              renderer.window.capture(true);
              capture = "confirmed";
            } catch {
              capture = "refused";
            }
          }
          const mods = nativeShortcutModifiers(eventValue(8));
          const modifierBits =
            Number(mods.shift) |
            (Number(mods.alt) << 1) |
            (Number(mods.ctrl) << 2) |
            (Number(mods.meta) << 3);
          const pointer = decodeNativePointer({
            kind: 3,
            phase: kind === 2 ? 1 : kind === 3 ? 2 : 3,
            x: eventValue(2),
            y: eventValue(3),
            pointerId: 1n,
            button: kind === 2 ? 0xffff : button,
            buttons,
            modifiers: modifierBits,
            pointerType: 1,
            primary: true,
            pressure: buttons ? 0.5 : 0,
            capture: capture === "confirmed" ? 2 : capture === "refused" ? 3 : 1,
            deltaX: kind === 2 ? eventValue(6) : 0,
            deltaY: kind === 2 ? eventValue(7) : 0,
            sampleCount: 1,
          });
          if (kind === 3) revokeRemoteDesktopControl();
          if (wasClickConsumed()) router.cancelPointer(1);
          else
            router.pointer(
              {
                ...pointer,
                background: skiaDesktopBackgroundAt(renderer.host, eventValue(2), eventValue(3)),
              },
              admission,
            );
          if (kind === 3 && button === 2)
            observeInput({
              type: "contextmenu",
              sample: { x: eventValue(2), y: eventValue(3), ...mods },
              background: skiaDesktopBackgroundAt(renderer.host, eventValue(2), eventValue(3)),
              // There is no additional OS context-menu default after observation.
              consume() {},
            });
          if (kind === 4 && buttons === 0) renderer.window.capture(false);
        } else if (kind === 5) {
          revokeRemoteDesktopControl();
          observeInput({ type: "wheel" });
          if (isInputShielded()) continue;
          router.wheel(decodeNativeSdlWheelRecord(eventValue, 16), admission);
        } else if (kind === 6 || kind === 7) {
          const mapped = mapSdlShortcutKey({
            phase: kind === 6 ? 1 : 2,
            location: eventValue(14) as 0 | 1 | 2 | 3,
            scancode: eventValue(7),
            keycode: eventValue(6),
            raw: eventValue(13),
            modifiers: eventValue(8),
            repeat: eventValue(9) !== 0,
          });
          if (mapped.status !== "mapped") {
            // A key the vocabulary has no name for is real hardware, not a
            // fault: it is dropped, as the browser adapter drops a key event
            // with no key or code. A malformed helper value still fails the
            // desktop. localStorage["yore.native.keyDebug"]="1" traces drops.
            if (!isUnnamedKey(mapped.reason))
              throw new Error(`Unsupported native key: ${mapped.reason}`);
            if (readLocalStorage("yore.native.keyDebug") === "1")
              console.debug("[native-key] dropped", mapped.reason, {
                scancode: eventValue(7),
                keycode: eventValue(6),
                location: eventValue(14),
              });
            continue;
          }
          if (kind === 6 && mapped.value.key === "Escape" && renderer.pointerLocked()) {
            renderer.releasePointerLock();
            continue;
          }
          let stopped = false;
          const wasStopped = () => stopped;
          const sample = {
            ...mapped.value,
            ...mapped.value.modifiers,
            composing: renderer.host.renderer.editingTarget()?.composing ?? false,
            inText: renderer.host.renderer.editingTarget() !== null,
            preventDefault() {},
            stopPropagation() {
              stopped = true;
            },
            consume() {
              stopped = true;
            },
          };
          observeInput({ type: "key", sample });
          if (!wasStopped()) {
            if (mapped.value.kind === "down") revokeRemoteDesktopControl();
            router.key({ ...mapped.value, composing: sample.composing }, admission);
          }
        } else if (kind === 8 || kind === 9) {
          revokeRemoteDesktopControl();
          if (!inputFocused) continue;
          const offset = (count: number) =>
            Array.from(text).slice(0, Math.max(0, count)).join("").length;
          renderer.host.renderer.textInput(
            kind === 8
              ? { type: "text", text }
              : {
                  type: "preedit",
                  text,
                  start: offset(eventValue(13)),
                  length:
                    offset(eventValue(13) + Math.max(0, eventValue(14))) - offset(eventValue(13)),
                },
          );
        }
        options.trace?.({
          kind: "input-dispatched",
          time: performance.now(),
          event: kind,
          duration: performance.now() - dispatchBegin,
        });
      }
      // The cursor under the pointer, re-read after input or a new frame:
      // content (a guest program's cursor) may change it with no motion.
      if (previousPointer && !renderer.pointerLocked() && (cursorStale || presented)) {
        cursorStale = false;
        const value = skiaPointerCursorAt(renderer.host, previousPointer.x, previousPointer.y);
        cursor.apply(
          value === null || typeof value === "string"
            ? (nativeCursorArtwork(cursorArtwork, value ?? "default", cursorScheme()) ?? value)
            : value,
        );
      }
      const now = performance.now();
      if (status.inFlight < 2) {
        const begin = performance.now();
        renderer.scheduler.advance(now - lastTick);
        renderer.retryFrame();
        options.trace?.({
          kind: "scheduler-advanced",
          time: performance.now(),
          duration: performance.now() - begin,
        });
        lastTick = now;
      }
    };
    lifetime.startPump(pump);
    const signal = () => {
      void dispose().catch(console.error);
    };
    process.on("SIGINT", signal);
    process.on("SIGTERM", signal);
    cleanups.push(() => {
      process.off("SIGINT", signal);
      process.off("SIGTERM", signal);
    });
    const ready = desktopSession
      .boot({
        user: options.bootUser,
        loggedOut: options.loggedOut,
        signal: bootAbort.signal,
      })
      .then(async () => {
        const pending = await nativeHostDirectory.pendingReauthorizations();
        if (pending.length > 0 && lifetime.active) {
          const names = pending.map((grant) => grant.name).join(", ");
          notify({
            title: "Imported Folder Grants",
            body:
              pending.length === 1
                ? `Reauthorize “${names}” in Settings ▸ Security ▸ Profile Transfer.`
                : `${String(pending.length)} imported folders (${names}) need reauthorization in Settings ▸ Security ▸ Profile Transfer.`,
          });
        }
      });
    // Startup in flight stops (Log On) or settles (desktop start) before the
    // owners it uses are released. A pump failure closes the desktop without
    // going through `dispose`, so abort here too. Its failure is reported
    // through `ready`.
    cleanups.push(async () => {
      bootAbort.abort();
      await ready.catch(() => {});
      // Retire applications while their audio, frame, VFS, and worker hosts
      // remain live. A guest can otherwise publish one last PCM/frame during
      // shutdown after those hosts have already been disposed.
      await owner.dispose();
    });
    void ready.catch(async (error: unknown) => {
      await lifetime.fail(error).catch(() => {});
    });
    return {
      owner,
      renderer,
      audio,
      ready,
      /** The cursor the pointer shows now (headless desktops; the SDL one
       *  shows itself). */
      cursor: () => headlessCursor,
      get active() {
        return lifetime.active;
      },
      closed,
      dispose,
      get transition() {
        return transition;
      },
    };
  } catch (initializationError) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError(
        [initializationError, cleanupError],
        "Native desktop initialization and rollback failed",
      );
    }
    throw initializationError;
  }
}

if (import.meta.main) {
  const argument = (name: string) => {
    const index = process.argv.indexOf(name);
    return index < 0 ? undefined : process.argv[index + 1];
  };
  const library = argument("--library"),
    profile = argument("--profile");
  if (!library || !profile)
    throw new Error(
      "Usage: bun scripts/native/desktop.ts --library <native-Skia.dylib> --profile <directory> [--deadline-ms <milliseconds>]",
    );
  const tracePath = argument("--trace");
  const records: NativeTrace[] = [];
  let dropped = 0;
  const trace = tracePath
    ? (record: NativeTrace) => {
        if (records.length >= 20000) {
          records.shift();
          dropped++;
        }
        records.push(record);
      }
    : undefined;
  const desktop = await startNativeDesktop({ library, profile, trace });
  const deadline = Number(argument("--deadline-ms") ?? 0);
  const deadlineTimer =
    deadline > 0
      ? setTimeout(() => {
          void desktop.dispose().catch(console.error);
        }, deadline)
      : null;
  try {
    await desktop.ready;
    await desktop.closed;
  } finally {
    if (deadlineTimer !== null) clearTimeout(deadlineTimer);
    if (tracePath)
      await writeFile(tracePath, JSON.stringify({ schema: 1, dropped, records }) + "\n");
  }
}
