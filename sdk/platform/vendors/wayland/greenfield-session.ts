// The Greenfield half of the Wayland compositor, run in its own worker
// (greenfield-worker.ts): the session, its guest clients and the wire bridge.
// Every userShell event leaves as a GreenfieldEvent of plain values (a
// browser surface carries geometry, a native surface also carries pixels); every GreenfieldCommand from the shell
// becomes a userShell action. The shell (compositor.ts) owns the windows.
import { surfaceFrames } from "./frames.ts";
import { promiseFrom } from "../../../std/promise.ts";
import type {
  CompositorSeat,
  CompositorSurface,
  GreenfieldDataSource,
  GreenfieldPipeReader,
  GreenfieldPipeWriter,
} from "../../../../vendor/greenfield/greenfield.d.mts";
import { installGreenfieldPage } from "./greenfield-page.ts";
import {
  buildWaylandSelectionMap,
  CLIPBOARD_PIPE_TIMEOUT_MS,
  clipboardDataEquals,
  clipboardDataTransferables,
  MAX_CLIPBOARD_ITEM_BYTES,
  normalizeClipboardMime,
  readNegotiatedSelection,
  sanitizeClipboardData,
  type WaylandClipboardData,
  type WaylandClipboardLimits,
} from "./clipboard.ts";
import type {
  GreenfieldCommand,
  GreenfieldEvent,
  WaylandGuestFd,
  WaylandSurfaceRef,
} from "./greenfield-protocol.ts";

type Boot = Extract<GreenfieldCommand, { type: "boot" }>;

type GuestMessage = Pick<Extract<GreenfieldCommand, { type: "feed" }>, "buffer" | "fds">;

/** The vendor declaration erases message()'s asynchronous return. Observe that
 * completion while retaining both the connection and rejection-handler receiver. */
export function receiveGreenfieldMessage(
  connection: { message(incoming: GuestMessage): unknown },
  message: GuestMessage,
  onRejected: (reason: unknown) => unknown,
): void {
  const result = connection.message(message);
  if (result && (typeof result === "object" || typeof result === "function") && "catch" in result) {
    const reject = result.catch;
    if (reject !== null && reject !== undefined) {
      if (typeof reject !== "function")
        throw new TypeError("Greenfield message result has a non-callable catch");
      Reflect.apply(reject, result, [onRejected]);
    }
  }
}

/** Boots Greenfield and returns the command handler. `post` sends an event to
 *  the shell, transferring `transfer`. */
export async function startGreenfieldSession(
  boot: Boot,
  post: (event: GreenfieldEvent, transfer?: Transferable[]) => unknown,
): Promise<(command: GreenfieldCommand) => void> {
  const page = await installGreenfieldPage(boot.root);
  page.setOutputSize(boot.outputWidth, boot.outputHeight);
  const pipes = createPipes(post);
  const { initWasm, createCompositorSession } =
    await import("../../../../vendor/greenfield/greenfield.mjs");
  // The two Emscripten libs (libpixman, libxkbcommon) are inlined in the bundle.
  await initWasm();
  // 'floating' is the built-in window manager (xdg_toplevel move/resize).
  const session = await createCompositorSession({ mode: "floating" });
  const actions: Omit<typeof session.userShell.actions, "pointerLeave"> & {
    pointerLeave?: typeof session.userShell.actions.pointerLeave;
  } = session.userShell.actions;
  const events = session.userShell.events;
  events.notify = (variant, message) => post({ type: "notify", variant, message });
  page.onCursor((cursor) =>
    post({ type: "cursor", cursor }, "data" in cursor ? [cursor.data.buffer as ArrayBuffer] : []),
  );

  // initScene needs one driver canvas; its scene is never shown (the shell
  // shows each surface in its own window), so it stays 1×1.
  const driver = document.createElement("canvas");
  driver.width = 1;
  driver.height = 1;
  actions.initScene(() => ({ canvas: driver, id: "driver" }));
  // What wl_output advertises: the desktop, not the 1×1 driver. Rootless
  // Xwayland sizes the X screen from it (codebutler/greenfield #11).
  const publishOutput = (width: number, height: number) => {
    page.setOutputSize(width, height);
    actions.setSceneOutputSize("driver", Math.max(1, width), Math.max(1, height));
  };
  publishOutput(boot.outputWidth, boot.outputHeight);
  // The Wayland globals (wl_compositor, wl_shm, wl_seat, xdg_wm_base) before
  // any client connects.
  session.globals.register();

  const selectionBridge = createGreenfieldSelectionBridge(
    session.globals.seat,
    () => session.display.nextEventSerial(),
    post,
  );

  const ref = (cs: CompositorSurface): WaylandSurfaceRef => ({ id: cs.id, client: cs.client.id });
  const surfaceOf = (surface: WaylandSurfaceRef): CompositorSurface => ({
    id: surface.id,
    client: { id: surface.client },
  });

  const frames = surfaceFrames(
    (surface) => post({ type: "frame-drawn", surface }),
    boot.pixelDebug ? (text) => post({ type: "log", text: "[linux-wl-draw] " + text }) : undefined,
  );
  if (boot.pixelDebug) events.surfaceCommitClock = () => performance.now();
  events.surfaceCreated = (cs) => post({ type: "surface-created", surface: ref(cs) });
  events.surfaceContentUpdated = (cs, content) => {
    const width = content.width || content.bitmap.width;
    const height = content.height || content.bitmap.height;
    const contentStartedAt = boot.pixelDebug
      ? performance.timeOrigin + performance.now()
      : undefined;
    const surface = ref(cs);
    const direct = typeof ImageBitmap !== "undefined" && content.bitmap instanceof ImageBitmap;
    const data = direct ? undefined : page.pixels(content.bitmap, width, height);
    if (direct) frames.update(surface, content);
    post(
      {
        type: "surface-content",
        surface,
        content: {
          width,
          height,
          data,
          contentStartedAt,
          parent: content.parent,
          geometry: content.geometry,
        },
      },
      data ? [data.buffer as ArrayBuffer] : [],
    );
  };
  events.surfaceTitleUpdated = (cs, title) =>
    post({ type: "surface-title", surface: ref(cs), title });
  events.surfaceAppIdUpdated = (cs, appId) =>
    post({ type: "surface-app-id", surface: ref(cs), appId });
  events.surfaceActivationUpdated = (cs, active) =>
    post({ type: "surface-activation", surface: ref(cs), active });
  events.surfaceAttentionRequested = (cs, requested) =>
    post({ type: "surface-attention-requested", surface: ref(cs), requested });
  events.surfaceFocusRequested = (cs) =>
    post({ type: "surface-focus-requested", surface: ref(cs) });
  events.surfaceDecorationModeUpdated = (cs, mode) =>
    post({ type: "surface-decoration-mode", surface: ref(cs), mode });
  events.surfaceMoveRequested = (cs) => post({ type: "surface-move-requested", surface: ref(cs) });
  events.surfaceMaximizeRequested = (cs, maximized) =>
    post({ type: "surface-maximize-requested", surface: ref(cs), maximized });
  events.surfaceMinimizeRequested = (cs) =>
    post({ type: "surface-minimize-requested", surface: ref(cs) });
  events.surfaceSizeLimitsUpdated = (cs, limits) =>
    post({ type: "surface-size-limits", surface: ref(cs), limits });
  events.surfaceResizeRequested = (cs, edges) =>
    post({ type: "surface-resize-requested", surface: ref(cs), edges });
  events.surfaceDestroyed = (cs) => {
    frames.destroy(ref(cs));
    post({ type: "surface-destroyed", surface: ref(cs) });
  };

  // --- the guest wire bridge -------------------------------------------------
  //
  // One Greenfield client per guest ctx (its vfd id), made from the low-level
  // seam `session.display.createClient(id)`. Guest bytes go in through
  // `connection.message`; everything the server sends — replies, configures,
  // input, frame callbacks, buffer releases and server→client fds (the
  // keymap) — leaves through `onFlush` as one push-in to the guest's IN queue.
  const guestClients = new Map<string, ReturnType<typeof session.display.createClient>>();
  const guestClientFor = (key: string) => {
    let client = guestClients.get(key);
    if (client) return client;
    client = session.display.createClient(key);
    // Greenfield allocates server→client fds through the client's
    // `inputOutput.mkstempMmap(blob)`; a guest client's fd must become a
    // virtio_wl vfd, so it is a carrier whose bytes onFlush lifts out.
    client.userData = { inputOutput: makeGuestInputOutput(pipes) };
    guestClients.set(key, client);
    const connection = client.connection;
    connection.onFlush = (
      wireMessages: readonly {
        buffer: ArrayBuffer;
        bufferOffset?: number;
        fds?: readonly (Uint8Array | number | object)[];
      }[],
    ) => {
      let total = 0;
      for (const m of wireMessages) total += m.bufferOffset ?? m.buffer.byteLength;
      const out = new Uint8Array(total);
      let offset = 0;
      const fds: WaylandGuestFd[] = [];
      for (const m of wireMessages) {
        const length = m.bufferOffset ?? m.buffer.byteLength;
        out.set(new Uint8Array(m.buffer, 0, length), offset);
        offset += length;
        for (const fd of m.fds || []) {
          const payload = guestFdPayload(fd);
          if (payload) fds.push(payload);
          else console.warn("[wayland] server→client fd is not a guest carrier; dropping", fd);
        }
      }
      if (!out.length && !fds.length) return;
      if (boot.trace) traceWire(key, "out", out, connection.wlObjects);
      if (boot.debug)
        post({
          type: "log",
          text: `pushIn client=${key} ${String(out.length)}B${fds.length ? ` +${String(fds.length)}fd` : ""}`,
        });
      post({ type: "push-in", clientId: key, bytes: out, fds: fds.length ? fds : undefined }, [
        out.buffer,
      ]);
    };
    void client.onClose?.().then(() => guestClients.delete(key));
    return client;
  };

  const attempt = (what: string, run: () => unknown) => {
    try {
      run();
    } catch (e) {
      console.debug(`[wayland] ${what} failed`, String(e));
    }
  };

  post({ type: "ready" });
  return (command) => {
    if (boot.debug && command.type !== "feed") post({ type: "log", text: JSON.stringify(command) });
    switch (command.type) {
      case "boot":
        return;
      case "bind-canvas":
        frames.bind(command);
        return;
      case "canvas-scale":
        frames.scale(command.surface, command.scale);
        return;
      case "frame-due":
        frames.due(command.surface);
        return;
      case "output-size": {
        publishOutput(command.width, command.height);
        return;
      }
      case "pointer-motion": {
        attempt("pointerMotion", () => {
          actions.pointerMotion(surfaceOf(command.surface), command.x, command.y);
        });
        return;
      }
      case "pointer-button": {
        attempt("pointerButton", () => {
          actions.pointerButton(surfaceOf(command.surface), command.button, command.released);
        });
        return;
      }
      case "pointer-leave": {
        attempt("pointerLeave", () => {
          actions.pointerLeave?.(surfaceOf(command.surface));
        });
        return;
      }
      case "key": {
        // Greenfield reads the physical key, the time and the lock modifiers.
        attempt("notifyKey", () => {
          actions.notifyKey(
            {
              code: command.code,
              timeStamp: performance.now(),
              getModifierState: () => false,
            } as unknown as KeyboardEvent,
            command.down,
          );
        });
        return;
      }
      case "activate":
        // A Linux window in front: sync the desktop clipboard into the seat.
        page.focus();
        selectionBridge.requestHostClipboard();
        {
          attempt("activateSurface", () => {
            actions.activateSurface(surfaceOf(command.surface));
          });
          return;
        }
      case "host-pipe-data": {
        pipes.hostData(command.pipe, command.bytes);
        return;
      }
      case "host-pipe-close": {
        pipes.hostClose(command.pipe);
        return;
      }
      case "clipboard-data": {
        selectionBridge.applyHostClipboard(command.id, command.data);
        return;
      }
      case "deactivate-all": {
        attempt("deactivateSurfaces", () => {
          actions.deactivateSurfaces();
        });
        return;
      }
      case "configure-size": {
        attempt("configureSurfaceSize", () => {
          actions.configureSurfaceSize(
            surfaceOf(command.surface),
            command.width,
            command.height,
            command.resizing,
          );
        });
        return;
      }
      case "request-close": {
        attempt("requestSurfaceClose", () => {
          actions.requestSurfaceClose(surfaceOf(command.surface));
        });
        return;
      }
      case "close-client":
        frames.closeClient(command.clientId);
        guestClients.delete(command.clientId);
        {
          attempt("closeClient", () => {
            actions.closeClient({ id: command.clientId });
          });
          return;
        }
      case "feed": {
        const client = guestClientFor(command.clientId);
        if (boot.trace)
          traceWire(
            command.clientId,
            "in",
            new Uint8Array(command.buffer.buffer),
            client.connection.wlObjects,
          );
        // message() parses asynchronously, so a malformed guest message
        // rejects; one bad message must not take the compositor down.
        try {
          receiveGreenfieldMessage(
            client.connection,
            { buffer: command.buffer, fds: command.fds },
            (e) => {
              console.error(`[wayland] message() rejected for client=${command.clientId}`, e);
            },
          );
        } catch (e) {
          console.error(`[wayland] message() threw for client=${command.clientId}`, e);
        }
        return;
      }
    }
  };
}

// Wire trace (`localStorage["yore.linux.wlTrace"]="1"`, then reload): the last
// 600 messages each way per guest client in the worker's `__wlTrace[id]` —
// time, direction, object id, the server's class for it, opcode, first word,
// size. When a client dies of "invalid object (N)", find the message whose
// object the server and the client disagree about.
function traceWire(
  clientId: string,
  dir: "in" | "out",
  bytes: Uint8Array,
  objects: Record<number, object | undefined>,
) {
  const g = globalThis as { __wlTrace?: Record<string, string[]> };
  const ring = ((g.__wlTrace ??= {})[clientId] ??= []);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const now = performance.now().toFixed(0);
  for (let off = 0; off + 8 <= bytes.length; ) {
    const id = view.getUint32(off, true);
    const word = view.getUint32(off + 4, true);
    const size = word >>> 16;
    if (size < 8) break;
    const arg = size >= 12 ? view.getUint32(off + 8, true) : "-";
    const kind = objects[id]?.constructor.name ?? "?";
    ring.push(
      `${now} ${dir} ${String(id)}:${kind} op${String(word & 0xffff)} a0=${String(arg)} size=${String(size)}`,
    );
    off += size;
  }
  if (ring.length > 600) ring.splice(0, ring.length - 600);
}

// --- server→client fd passing (the keymap-fd carrier) ----------------------
//
// Greenfield calls `client.userData.inputOutput.mkstempMmap(blob)` to allocate a
// memory-backed fd it then sends to the client (wl_keyboard.keymap). A guest
// client's fd must become a host→guest virtio_wl vfd delivered over
// SCM_RIGHTS, so mkstempMmap returns a CARRIER tagging the bytes; onFlush lifts
// them out (guestFdPayload) and the kernel materializes the vfd. The carrier
// still has Greenfield's InputOutputFD shape so code touching it after the
// send does not crash.

const GUEST_FD_TAG = Symbol("yore-guest-fd");

type FdCarrier = {
  [GUEST_FD_TAG]: Uint8Array;
  write(): Promise<void>;
  read(): Promise<Blob>;
  readBlob(): Promise<Blob>;
  readStream(): Promise<ReadableStream<Uint8Array>>;
  close(): Promise<void>;
  fd?: FdCarrier;
};

// --- pipes (clipboard transfers) -------------------------------------------
//
// Greenfield moves selection data through pipes. Copying out of the guest, it
// makes one with `mkfifo()`, sends the write end in wl_data_source.send and
// reads the other: the write end becomes a HOST pipe the guest writes into,
// whose bytes and end come back as `host-pipe-data`/`host-pipe-close`. Pasting
// into the guest, wl_data_offer.receive brings a GUEST pipe (`{ pipe }` in the
// fds), which Greenfield wraps with `wrapFD` and writes the selection into.

const GUEST_PIPE_TAG = Symbol("yore-guest-pipe");

type Post = (event: GreenfieldEvent, transfer?: Transferable[]) => unknown;
type Pipes = ReturnType<typeof createPipes>;

export interface GreenfieldPipeOptions {
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
}

/** In-memory pipe pair for `HostSelectionDataSource.inputOutput.mkfifo()` (used
 *  when Xwayland requests the host selection through Greenfield's seat). */
function createMemoryPipeInputOutput(): {
  mkfifo(): Promise<[GreenfieldPipeReader, GreenfieldPipeWriter]>;
} {
  return {
    mkfifo() {
      return promiseFrom((): [GreenfieldPipeReader, GreenfieldPipeWriter] => {
        const chunks: Blob[] = [];
        let done = false;
        let finish!: () => void;
        const closed = new Promise<void>((resolve) => {
          finish = resolve;
        });
        const end = () => {
          if (done) return;
          done = true;
          finish();
        };
        const read = async () => {
          await closed;
          return new Blob(chunks);
        };
        const reader: GreenfieldPipeReader = {
          read,
          readBlob: read,
          async readStream() {
            return (await read()).stream();
          },
          close() {
            return promiseFrom(end);
          },
        };
        const writer: GreenfieldPipeWriter = {
          write(data: Blob) {
            return promiseFrom(() => {
              if (!done) chunks.push(data);
            });
          },
          close() {
            return promiseFrom(end);
          },
        };
        writer.fd = writer;
        return [reader, writer];
      });
    },
  };
}

/**
 * A Wayland `wl_data_source` backed by the host desktop's multi-MIME clipboard.
 * Advertises text, HTML, images, and extra supported MIME types, and always
 * closes the guest pipe even if a client asks for an unoffered MIME type.
 */
export class HostSelectionDataSource implements GreenfieldDataSource {
  readonly inputOutput = createMemoryPipeInputOutput();
  readonly mimeTypes: string[];
  accepted = false;
  compositorAction = 0;
  currentDndAction = 0;
  dndActions = 0;
  setSelection = false;
  version = 3;
  dataOffer?: unknown;
  readonly #entries: Map<string, Uint8Array>;
  readonly #canonicalEntries: Map<string, Uint8Array>;
  #destroyListeners: Array<() => void> = [];
  #destroyResolve!: () => void;
  readonly #destroyPromise: Promise<void>;

  constructor(readonly data: WaylandClipboardData) {
    const map = buildWaylandSelectionMap(data);
    this.#entries = new Map(Object.entries(map));
    this.#canonicalEntries = new Map();
    for (const [mime, bytes] of this.#entries) {
      const norm = normalizeClipboardMime(mime);
      if (norm && !this.#canonicalEntries.has(norm.canonical)) {
        this.#canonicalEntries.set(norm.canonical, bytes);
      }
    }
    this.mimeTypes = Array.from(this.#entries.keys());
    this.#destroyPromise = new Promise<void>((resolve) => {
      this.#destroyResolve = resolve;
    });
    void this.#destroyPromise.then(() => {
      for (const listener of Array.from(this.#destroyListeners)) listener();
    });
  }

  send(mimeType: string, ioFD: GreenfieldPipeWriter): void {
    let bytes = this.#entries.get(mimeType);
    if (!bytes) {
      const norm = normalizeClipboardMime(mimeType);
      if (norm) bytes = this.#canonicalEntries.get(norm.canonical);
    }
    const write = bytes
      ? ioFD.write(new Blob([new Uint8Array(bytes)], { type: mimeType }))
      : Promise.resolve();
    void write
      .catch(() => {})
      .finally(() => {
        void ioFD.close().catch(() => {});
      });
  }

  accept(): void {}
  action(): void {}
  cancel(): void {}
  dndDropPerformed(): void {}
  notifyFinish(): void {
    this.dataOffer = undefined;
  }
  addDestroyListener(destroyListener: () => void): void {
    this.#destroyListeners.push(destroyListener);
  }
  removeDestroyListener(destroyListener: () => void): void {
    this.#destroyListeners = this.#destroyListeners.filter((l) => l !== destroyListener);
  }
  destroyDataSource(): void {
    this.#destroyResolve();
  }
  onDestroy(): Promise<void> {
    return this.#destroyPromise;
  }
}

async function readDataSourceMime(
  dataSource: GreenfieldDataSource,
  mimeType: string,
  maxBytes: number,
  timeoutMs: number,
): Promise<Uint8Array | null> {
  const [readFD, writeFD] = await dataSource.inputOutput.mkfifo();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    dataSource.send(mimeType, writeFD);
    const blob = await new Promise<Blob>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Timed out reading Wayland clipboard MIME ${mimeType}`));
      }, timeoutMs);
      void readFD.readBlob().then(resolve, reject);
    });
    if (blob.size <= 0 || blob.size > maxBytes) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return bytes.byteLength <= maxBytes ? bytes : null;
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    void readFD.close().catch(() => {});
  }
}

export interface GreenfieldSelectionBridgeOptions {
  readonly limits?: WaylandClipboardLimits;
  readonly timeoutMs?: number;
}

/**
 * Bidirectional multi-MIME clipboard bridge directly over Greenfield's `wl_seat`.
 * Replaces Greenfield's built-in `navigator.clipboard` shim (which was text-only
 * or limited to 3 MIMEs with size-only deduplication and clipboard wipes).
 */
export function createGreenfieldSelectionBridge(
  seat: CompositorSeat,
  nextSerial: () => number,
  post: Post,
  options: GreenfieldSelectionBridgeOptions = {},
) {
  const timeoutMs = options.timeoutMs ?? CLIPBOARD_PIPE_TIMEOUT_MS;
  const limits = options.limits ?? {};
  let nextReadId = 1;
  let latestReadId = 0;
  let guestSelectionGen = 0;
  let lastHostSelection: WaylandClipboardData | null = null;

  const onSeatSelection = () => {
    const source = seat.selectionDataSource;
    if (!source || source instanceof HostSelectionDataSource) return;
    const current = ++guestSelectionGen;
    void readNegotiatedSelection(
      source.mimeTypes,
      (mime, maxBytes) => readDataSourceMime(source, mime, maxBytes, timeoutMs),
      limits,
    )
      .then((data) => {
        if (current !== guestSelectionGen || !data) return;
        // A guest now owns the selection; next host focus should re-assert host clipboard if needed.
        lastHostSelection = null;
        const { payload, transfer } = clipboardDataTransferables(data);
        post({ type: "clipboard-write", data: payload }, transfer);
      })
      .catch((err: unknown) => {
        console.debug("[wayland] guest selection read failed", err);
      });
  };
  seat.selectionListeners.push(onSeatSelection);

  return {
    requestHostClipboard(): number {
      const id = nextReadId++;
      latestReadId = id;
      post({ type: "clipboard-read", id });
      return id;
    },
    applyHostClipboard(id: number, raw: WaylandClipboardData | null): void {
      if (id !== latestReadId) return;
      const data = sanitizeClipboardData(raw, limits);
      if (!data) return;
      if (
        seat.selectionDataSource instanceof HostSelectionDataSource &&
        clipboardDataEquals(data, lastHostSelection)
      ) {
        return;
      }
      lastHostSelection = data;
      // Bump guestSelectionGen so any in-flight read from an older guest selection is ignored.
      guestSelectionGen++;
      seat.setSelectionInternal(new HostSelectionDataSource(data), nextSerial());
    },
    dispose(): void {
      guestSelectionGen++;
      latestReadId = -1;
      const idx = seat.selectionListeners.indexOf(onSeatSelection);
      if (idx >= 0) seat.selectionListeners.splice(idx, 1);
    },
  };
}

export function createPipes(post: Post, options: GreenfieldPipeOptions = {}) {
  const maxBytes = options.maxBytes ?? MAX_CLIPBOARD_ITEM_BYTES;
  const timeoutMs = options.timeoutMs ?? CLIPBOARD_PIPE_TIMEOUT_MS;
  const reading = new Map<
    number,
    {
      chunks: Uint8Array[];
      totalBytes: number;
      resolve: () => void;
      reject: (reason: Error) => void;
      done: boolean;
    }
  >();
  let next = 1;
  const blobOf = (chunks: Uint8Array[]) => new Blob(chunks as BlobPart[]);
  return {
    /** A host pipe: [what Greenfield reads, the end the guest is given]. */
    create(): [GreenfieldPipeReader, GreenfieldPipeWriter] {
      const pipe = next++;
      let resolve!: () => void;
      let reject!: (reason: Error) => void;
      const ended = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      // Prevent unhandled rejections if a pipe overflows before `read()` is awaited.
      void ended.catch(() => {});
      const entry = { chunks: [] as Uint8Array[], totalBytes: 0, resolve, reject, done: false };
      reading.set(pipe, entry);
      const read = async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await new Promise<void>((res, rej) => {
            timer = setTimeout(() => {
              if (!entry.done) {
                entry.done = true;
                entry.chunks.length = 0;
                reading.delete(pipe);
                rej(new Error("Host clipboard pipe timed out"));
              }
            }, timeoutMs);
            void ended.then(res, rej);
          });
          return blobOf(entry.chunks);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      };
      const reader: GreenfieldPipeReader & { write(): Promise<void> } = {
        read,
        readBlob: read,
        async readStream() {
          return (await read()).stream();
        },
        write() {
          return promiseFrom(() => {
            throw new Error("[wayland] a pipe's read end cannot be written");
          });
        },
        close() {
          return promiseFrom(() => {
            if (entry.done) return;
            entry.done = true;
            reading.delete(pipe);
            entry.resolve();
          });
        },
      };
      const writer = { [GUEST_PIPE_TAG]: pipe, async write() {}, async close() {} } as Record<
        string | symbol,
        unknown
      >;
      writer.fd = writer;
      return [reader, writer as unknown as GreenfieldPipeWriter];
    },
    hostData(pipe: number, bytes: Uint8Array) {
      const entry = reading.get(pipe);
      if (!entry || entry.done) return;
      entry.totalBytes += bytes.byteLength;
      if (entry.totalBytes > maxBytes) {
        entry.done = true;
        entry.chunks.length = 0;
        reading.delete(pipe);
        entry.reject(new Error(`Clipboard pipe exceeded ${String(maxBytes)} byte cap`));
        return;
      }
      entry.chunks.push(bytes);
    },
    hostClose(pipe: number) {
      const entry = reading.get(pipe);
      if (!entry || entry.done) return;
      entry.done = true;
      reading.delete(pipe);
      entry.resolve();
    },
    /** Greenfield's handle on a guest pipe it writes the selection into. */
    guest(pipe: number) {
      let closed = false;
      const fd = {
        async write(data: Blob) {
          if (closed) return;
          const bytes = new Uint8Array(await data.arrayBuffer());
          post({ type: "guest-pipe-write", pipe, bytes }, [bytes.buffer]);
        },
        close() {
          return promiseFrom(() => {
            if (closed) return;
            closed = true;
            post({ type: "guest-pipe-close", pipe });
          });
        },
        read(this: void): Promise<Blob> {
          return promiseFrom(() => {
            throw new Error("[wayland] a guest pipe's write end cannot be read");
          });
        },
      };
      return Object.assign(fd, { fd, readBlob: fd.read, readStream: fd.read });
    },
  };
}

function makeGuestInputOutput(pipes: Pipes) {
  return {
    async mkstempMmap(data: { arrayBuffer: () => Promise<ArrayBuffer> }) {
      return makeCarrier(new Uint8Array(await data.arrayBuffer()));
    },
    mkfifo() {
      return promiseFrom(() => {
        return pipes.create();
      });
    },
    wrapFD(fd: unknown, type?: string) {
      if (fd instanceof Uint8Array) return makeCarrier(fd);
      if (fd && typeof fd === "object" && "pipe" in fd && type === "pipe-write")
        return pipes.guest((fd as { pipe: number }).pipe);
      throw new Error(`[wayland] wrapFD(${String(type)}) unsupported for guest clients`);
    },
  };
}

/** The carrier doubles as its own `.fd`, the value Greenfield marshals. */
function makeCarrier(bytes: Uint8Array): FdCarrier {
  const blob = () => new Blob([bytes as BlobPart]);
  const carrier: FdCarrier = {
    [GUEST_FD_TAG]: bytes,
    async write() {},
    read() {
      return promiseFrom(() => {
        return blob();
      });
    },
    readBlob() {
      return promiseFrom(() => {
        return blob();
      });
    },
    readStream() {
      return promiseFrom(() => {
        return blob().stream();
      });
    },
    async close() {},
  };
  carrier.fd = carrier;
  return carrier;
}

function guestFdPayload(fd: unknown): WaylandGuestFd | null {
  if (fd && typeof fd === "object" && GUEST_PIPE_TAG in fd) {
    const pipe = Reflect.get(fd, GUEST_PIPE_TAG);
    if (typeof pipe === "number") return { pipe };
  }
  if (fd && typeof fd === "object" && GUEST_FD_TAG in fd) return (fd as FdCarrier)[GUEST_FD_TAG];
  if (fd && typeof fd === "object" && "fd" in fd) {
    const inner = (fd as { fd: unknown }).fd;
    if (inner && typeof inner === "object" && GUEST_FD_TAG in inner)
      return (inner as FdCarrier)[GUEST_FD_TAG];
  }
  return null;
}
