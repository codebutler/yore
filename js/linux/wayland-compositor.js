// js/linux/wayland-compositor.js — host-side Greenfield Wayland compositor (Phase 2, sub-step 2a).
//
// Boots the vendored Greenfield compositor (vendor/greenfield/greenfield.mjs)
// in "DOM-windows" mode: instead of compositing every Wayland surface onto a
// single output canvas, we drive off `session.userShell.events.surface*` and
// map each surface to its OWN pc cb-window with its OWN <canvas>. Greenfield
// still needs ONE driver canvas at `initScene` time (it owns the scene graph /
// renderer); that canvas is kept hidden — the visible pixels live in the
// per-surface window canvases, painted from `surfaceContentUpdated.content.bitmap`.
//
// Surface → cb-window lifecycle (per the Phase 2 design):
//   surfaceCreated        → mountWindow({ app:'linux', instanceKey:<surfaceId>, … })
//                           with a <canvas> created in the window's shadow root.
//   surfaceContentUpdated → size the canvas to the frame + drawImage(bitmap).
//   surfaceTitleUpdated   → win.setTitle(title).
//   surfaceDestroyed      → closeWindow(win).
//
// 2a smoke: launchWebApp(url) drives `createAppLauncher(session,'web')` — used to
// render Greenfield's OWN prebuilt web:// wl-eyes (no guest Linux), proving the
// vendoring + surface→cb-window pipeline end to end.
//
// This module is intentionally self-contained and does NOT touch the linux-wasm
// kernel — the worker→main wl-wire inversion + guest shm pools land in 2b/2c.

import {
  initWasm,
  createCompositorSession,
  createAppLauncher,
} from "../../vendor/greenfield/greenfield.mjs";
import { mountWindow } from "../app-mount.js";
import { closeWindow } from "../window-actions.js";
import { activateWindow } from "../window-manager/index.js";

// Module-level guard: a Greenfield session owns process-global state (the single
// window `message` listener for web-app frames, the wasm libs). Only one
// compositor session may exist per page; subsequent callers share it. This is
// the same shape as other singleton host services (kernel-service), not app
// closure state — the compositor is a system service, not a windowed app.
/** @type {Promise<WaylandCompositor> | null} */
let sessionPromise = null;

// Gated diagnostic logging (set `window.__linuxWlDebug = true` before boot).
const wlDebug =
  typeof window !== "undefined" && /** @type {any} */ (window).__linuxWlDebug === true;

/**
 * @typedef {import('../../vendor/greenfield/greenfield.mjs').CompositorSession} CompositorSession
 * @typedef {import('../../vendor/greenfield/greenfield.mjs').AppContext} AppContext
 */

/**
 * @typedef {object} WaylandCompositor
 * @property {CompositorSession} session
 * @property {(url: string | URL) => AppContext} launchWebApp
 * @property {() => Map<string, HTMLElement>} windows
 * @property {(clientId: number|string, buffer: Uint8Array, fds: Uint8Array[], replyTo: (reply: Uint8Array, fds?: Uint8Array[]) => void) => void} feedFromGuest
 *   Phase 2 (2b): feed a guest connection's outbound wayland bytes into a
 *   Greenfield client; replies flow back via `replyTo` (→ guest IN vring).
 * @property {(fn: ((clientId: string|number, bytes: Uint8Array) => void) | null) => void} setPushIn
 *   Phase 4e: install the async server→guest IN-vring sink (the boot handle's
 *   `pushIn`). Used for events Greenfield emits OUTSIDE a guest SEND round-trip
 *   (pointer enter/motion, keyboard, frame callbacks) — those have no `replyTo`
 *   to ride, so they go straight to the IN vring + IRQ to wake the guest.
 * @property {() => void} beginGuestSend  open a synchronous SEND round-trip window.
 * @property {() => void} endGuestSend    close it (later events go async via pushIn).
 * @property {(x: number, y: number, key?: string) => boolean} pointerMove
 *   Phase 2 (2c): forward pointer motion to a guest surface (input + repaint nudge).
 */

/**
 * @typedef {object} SurfaceRecord
 * @property {HTMLElement | null} win
 * @property {HTMLCanvasElement | null} canvas
 * @property {CanvasRenderingContext2D | null} ctx
 * @property {{ bitmap: ImageBitmap, width: number, height: number }[] | null} pending
 *   Frames received before the window finished mounting (coalesced to the latest).
 *   Set to null once the window's canvas is live.
 * @property {any} [cs] the Greenfield CompositorSurface (for input forwarding).
 * @property {string|number} [clientId] the Greenfield client id (for closeClient).
 * @property {boolean} [destroying] set once we've initiated teardown (avoids loops).
 */

/**
 * Boot (or return the already-booted) Greenfield compositor and wire its
 * surface lifecycle to pc cb-windows. Idempotent — concurrent callers await
 * the same in-flight boot (no double-mount race).
 *
 * @returns {Promise<WaylandCompositor>}
 */
export function getWaylandCompositor() {
  return (sessionPromise ||= boot());
}

async function boot() {
  // 1. Load the two Emscripten wasm libs (libpixman / libxkbcommon). They are
  //    inlined as base64 data URIs inside the bundle, so this neither fetches
  //    a .wasm nor needs a classic <script> — it just instantiates them.
  await initWasm();

  // 2. Create the floating-mode session. 'floating' gives the built-in window
  //    manager (xdg_toplevel move/resize semantics) which the wl-eyes client
  //    relies on; the DOM-windows shell layers our cb-windows on top.
  const session = await createCompositorSession({ mode: "floating" });
  session.userShell.events.notify = (variant, message) =>
    console.warn("[greenfield]", variant, message);

  // 3. initScene needs ONE driver canvas (Greenfield's renderer target). In
  //    DOM-windows mode it never becomes visible — the per-surface window
  //    canvases are what the user sees. Keep it off-screen but attached so the
  //    renderer's size probes work. A fixed 1×1 is fine; the real per-window
  //    sizes come from each surface's content frame.
  const driverCanvas = document.createElement("canvas");
  driverCanvas.id = "cb-wayland-driver";
  driverCanvas.width = 1;
  driverCanvas.height = 1;
  Object.assign(driverCanvas.style, {
    position: "fixed",
    left: "-99999px",
    top: "0",
    width: "1px",
    height: "1px",
    pointerEvents: "none",
  });
  document.body.appendChild(driverCanvas);
  session.userShell.actions.initScene(() => ({ canvas: driverCanvas, id: "driver" }));

  // 4. Advertise the Wayland globals (wl_compositor / wl_shm / wl_seat /
  //    xdg_wm_base). wl-eyes binds xdg_wm_base, so this must run before any
  //    client connects.
  session.globals.register();

  // surfaceKey (string "<clientId>:<surfaceId>") → SurfaceRecord
  /** @type {Map<string, SurfaceRecord>} */
  const surfaces = new Map();
  const keyOf = (cs) => `${cs.client.id}:${cs.id}`;

  const events = session.userShell.events;

  events.surfaceCreated = (compositorSurface) => {
    const key = keyOf(compositorSurface);
    if (surfaces.has(key)) return;
    // Reserve the slot synchronously so a fast surfaceContentUpdated that lands
    // before the async mount resolves doesn't trigger a second mount.
    /** @type {SurfaceRecord} */
    const record = {
      win: null,
      canvas: null,
      ctx: null,
      pending: [],
      cs: compositorSurface,
      clientId: compositorSurface.client?.id,
      destroying: false,
    };
    surfaces.set(key, record);

    mountWindow({
      app: "linux",
      instanceKey: key,
      title: "Wayland",
      width: 320,
      height: 240,
      setup(win, root) {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        canvas.style.display = "block";
        canvas.style.imageRendering = "pixelated";
        // The surface canvas is the window BODY — keyboard input is pulled off
        // it, so make it focusable. The cb-window TITLEBAR (pc chrome) keeps its
        // own drag/move; we only listen on the body canvas, never the titlebar.
        canvas.tabIndex = -1;
        canvas.style.outline = "none";
        root.appendChild(canvas);
        const ctx = canvas.getContext("2d");
        record.win = win;
        record.canvas = canvas;
        record.ctx = ctx;
        wireInput(record);
        wireLifecycle(record);
        // Drain any frames that arrived before the window finished mounting.
        const pending = record.pending;
        record.pending = null;
        for (const content of pending) paintSurface(record, content);
      },
    }).catch((e) => {
      console.error("[greenfield] mountWindow failed", e);
      surfaces.delete(key);
    });
  };

  // --- 3a: input forwarding (cb-window body canvas → Greenfield seat) --------
  //
  // The browser already hit-tested which window a pointer event belongs to
  // (it landed on THIS surface's canvas), so we use the DOM-windows direct-
  // delivery actions (pointerMotion/pointerLeave) with surface-LOCAL coords.
  // Coords map: the canvas backing store is the surface's native pixel size,
  // but its CSS box may be scaled (window resize) — divide the pointer offset
  // within the rendered rect by the rect size and multiply by the native size.
  function surfaceCoords(record, ev) {
    const { canvas } = record;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const sx = ((ev.clientX - rect.left) / rect.width) * canvas.width;
    const sy = ((ev.clientY - rect.top) / rect.height) * canvas.height;
    return { x: sx, y: sy };
  }

  function wireInput(record) {
    const { canvas, cs } = record;
    if (!canvas) return;
    const actions = session.userShell.actions;

    canvas.addEventListener("pointermove", (ev) => {
      const p = surfaceCoords(record, ev);
      if (!p) return;
      try {
        actions.pointerMotion(cs, p.x, p.y);
      } catch (e) {
        console.debug("[wayland] pointerMotion failed", String(e));
      }
    });

    // Pointer enter / button-down focus the surface (Wayland only delivers
    // pointer/keyboard to the focused surface) and raise the pc window. The
    // UserShell exposes no button-delivery action, so down/up are treated as
    // focus gestures here (wl-eyes needs only motion; see report concerns).
    const focus = () => {
      try {
        actions.activateSurface?.(cs);
      } catch (e) {
        console.debug("[wayland] activateSurface failed", String(e));
      }
    };
    canvas.addEventListener("pointerenter", focus);
    canvas.addEventListener("pointerdown", () => {
      focus();
      canvas.focus();
    });
    canvas.addEventListener("pointerleave", () => {
      try {
        actions.pointerLeave?.(cs);
      } catch (e) {
        console.debug("[wayland] pointerLeave failed", String(e));
      }
    });

    // Keyboard: the broker only delivers keydown, and Wayland needs key UP
    // too, so listen directly on the focusable canvas. notifyKey takes a real
    // KeyboardEvent (it reads .code). Only forward while this surface is the
    // focused one — pointerenter/down set that via activateSurface.
    canvas.addEventListener("keydown", (ev) => {
      try {
        actions.notifyKey(ev, true);
      } catch (e) {
        console.debug("[wayland] notifyKey down failed", String(e));
      }
    });
    canvas.addEventListener("keyup", (ev) => {
      try {
        actions.notifyKey(ev, false);
      } catch (e) {
        console.debug("[wayland] notifyKey up failed", String(e));
      }
    });
  }

  // --- 3b: window lifecycle (cb-window × ⇄ guest xdg_toplevel) ----------------
  //
  // Clicking the cb-window × must ask the GUEST client to exit (closeClient →
  // the client's socket closes → its xdg_toplevel/surface tear down), not just
  // yank the pc window out from under a still-running process. We override the
  // window's close action so × routes to closeClient; the resulting
  // surfaceDestroyed then does the real closeWindow + map cleanup. If the
  // client is already gone, fall through to a direct closeWindow.
  function wireLifecycle(record) {
    const { win } = record;
    if (!win) return;
    // Destroy the pc window directly, bypassing our own close-action override
    // (which routes through closeClient) so we never re-enter it. closeWindow →
    // _closeAction → … would loop forever otherwise.
    const destroyNow = () => {
      win._closeAction = null;
      closeWindow(win);
    };
    // The × button calls closeWindow, which invokes this override. Ask the
    // GUEST client to exit; its surfaceDestroyed then does the real teardown.
    win._closeAction = () => {
      if (record.destroying) {
        destroyNow();
        return;
      }
      record.destroying = true;
      const id = record.clientId;
      try {
        if (id != null) session.userShell.actions.closeClient({ id });
        else destroyNow();
      } catch (e) {
        console.debug("[wayland] closeClient failed; closing window directly", String(e));
        destroyNow();
        return;
      }
      // Safety net: if the guest never tears the surface down (e.g. a wedged
      // client), close the pc window anyway after a grace period.
      setTimeout(() => {
        if (surfaces.has(keyOf(record.cs))) destroyNow();
      }, 2000);
    };
  }

  events.surfaceContentUpdated = (compositorSurface, content) => {
    const record = surfaces.get(keyOf(compositorSurface));
    if (!record) return;
    if (!record.ctx) {
      // Window still mounting — queue the latest frame (coalesce to one).
      if (record.pending) record.pending = [content];
      return;
    }
    paintSurface(record, content);
  };

  events.surfaceTitleUpdated = (compositorSurface, title) => {
    const record = surfaces.get(keyOf(compositorSurface));
    if (record?.win && typeof record.win.setTitle === "function") {
      record.win.setTitle(title || "Wayland");
    }
  };

  // app-id is a fallback title source when no human title was set.
  events.surfaceAppIdUpdated = (compositorSurface, appId) => {
    const record = surfaces.get(keyOf(compositorSurface));
    if (record?.win && appId && !record.win.getAttribute("label")) {
      record.win.setTitle(appId);
    }
  };

  // 3b: reflect Greenfield's activation state onto pc. When Greenfield makes a
  // guest surface active (it became the focused/raised toplevel), raise the
  // matching cb-window so pc's active chrome + key-handler stack agree with the
  // seat focus. Avoid re-entrancy: activateWindow only flips pc state.
  events.surfaceActivationUpdated = (compositorSurface, active) => {
    if (!active) return;
    const record = surfaces.get(keyOf(compositorSurface));
    if (record?.win && !record.win.classList.contains("active")) {
      try {
        activateWindow(record.win);
      } catch (e) {
        console.debug("[wayland] activateWindow failed", String(e));
      }
    }
  };

  // The guest surface went away (client exited, toplevel destroyed, or our own
  // closeClient took effect). Tear down the pc window + drop the map entry.
  // `destroying` is already set if this came from the × button's closeClient.
  events.surfaceDestroyed = (compositorSurface) => {
    const key = keyOf(compositorSurface);
    const record = surfaces.get(key);
    if (!record) return;
    surfaces.delete(key);
    record.destroying = true;
    if (record.win) {
      // Clear our close-action override first so closeWindow does its plain
      // destroy (the guest is already gone; don't re-route through closeClient).
      record.win._closeAction = null;
      closeWindow(record.win);
    }
  };

  // --- Phase 2 (2b): the guest wl-wire bridge --------------------------------
  //
  // The linux-wasm guest's virtio_wl device (in the kernel worker) posts a
  // client's outbound wayland bytes to the main thread via os.wayland (boot
  // option). We feed those into a Greenfield client created off the LOW-LEVEL
  // seam `session.display.createClient(id)`; the client's `connection.onFlush`
  // gives us the compositor's reply bytes, which we hand back to the guest via
  // the `replyTo` callback (→ os.wayland_in → IN vring). One Greenfield client
  // per guest ctx vfd_id (the `clientId`).

  /** clientId (string) → { client, replyTo } */
  const guestClients = new Map();

  // Async server→guest IN-vring sink (the boot handle's `pushIn`), installed by
  // kernel-service via setPushIn once the kernel is up. Greenfield emits many
  // events OUTSIDE a guest SEND round-trip — pointer enter/motion/leave,
  // keyboard, frame callbacks, wl_buffer.release. Those have no in-flight
  // `replyTo` SAB slot to ride, so they must be delivered asynchronously over
  // the IN vring (which raises the IRQ and wakes the guest if it's parked in
  // poll()/wl_display_dispatch). `feedDepth > 0` means we're inside a
  // synchronous feedFromGuest (a guest SEND): those replies ride `replyTo`
  // instead so the worker's blocked SAB round-trip unblocks with them.
  /** @type {((clientId: string|number, bytes: Uint8Array) => void) | null} */
  let pushIn = null;
  let feedDepth = 0;

  /** Get (or lazily create) the Greenfield client for a guest connection. */
  function guestClientFor(clientId, replyTo) {
    const key = String(clientId);
    let entry = guestClients.get(key);
    if (entry) {
      entry.replyTo = replyTo; // refresh the reply sink (worker may re-post)
      return entry;
    }
    const client = session.display.createClient(key);
    // Greenfield's server→client fd-passing facility. Several protocol events
    // ship an fd to the client (most notably wl_keyboard.keymap, which carries
    // the xkb keymap as a memory-backed fd). Greenfield asks the client's
    // `userData.inputOutput.mkstempMmap(blob)` to allocate that fd; the web://
    // path uses WebInputOutput (returns a Uint8Array as the "fd"). For a guest
    // client the fd must become a host→guest virtio_wl vfd the client receives
    // over SCM_RIGHTS, so we instead return a tagged carrier whose BYTES we lift
    // out in onFlush below and ship to the worker (→ VFD_NEW + VFD_RECV). The
    // carrier's `.fd` is the object that lands in the wire message's `fds` array.
    client.userData = { inputOutput: makeGuestInputOutput() };
    entry = { client, replyTo };
    guestClients.set(key, entry);
    // Outbound: Greenfield → guest. onFlush hands us the queued wire messages;
    // each carries an ArrayBuffer `buffer` written up to `bufferOffset` bytes,
    // plus a `fds` array (the fd VALUES marshalled positionally — for a guest
    // client these are our mkstempMmap carriers). Concatenate the bytes to one
    // blob; collect each carrier's payload bytes IN ORDER. The worker turns each
    // payload into a host→guest vfd and delivers it alongside the reply bytes so
    // the client receives the keymap fd over SCM_RIGHTS.
    client.connection.onFlush = (wireMessages) => {
      let total = 0;
      for (const m of wireMessages) total += m.bufferOffset ?? m.buffer.byteLength;
      const out = new Uint8Array(total);
      let off = 0;
      /** @type {Uint8Array[]} */
      const fdPayloads = [];
      for (const m of wireMessages) {
        const len = m.bufferOffset ?? m.buffer.byteLength;
        out.set(new Uint8Array(m.buffer, 0, len), off);
        off += len;
        for (const fd of m.fds || []) {
          const payload = guestFdPayload(fd);
          if (payload) fdPayloads.push(payload);
          else console.warn("[wayland] server→client fd is not a guest carrier; dropping", fd);
        }
      }
      if (!out.length && !fdPayloads.length) return;
      // Inside a synchronous guest SEND (feedDepth>0): ride the `replyTo` SAB
      // slot so the worker's blocked round-trip unblocks with these bytes
      // (and any fds, e.g. the keymap, which only ever ship during a SEND).
      if (feedDepth > 0 && entry.replyTo) {
        entry.replyTo(out, fdPayloads);
        return;
      }
      // Unsolicited (pointer/keyboard/frame): there's no in-flight SAB slot, so
      // deliver over the IN vring + IRQ. These events carry no fds.
      if (out.length && pushIn) {
        if (wlDebug)
          console.debug(`[wayland] pushIn client=${key} ${out.length}B (async server→guest)`);
        pushIn(key, out);
      } else if (out.length) {
        console.warn("[wayland] unsolicited server→client bytes but no pushIn sink; dropping");
      }
      if (fdPayloads.length) {
        console.warn(
          "[wayland] unsolicited server→client fds dropped (no async fd path)",
          fdPayloads.length,
        );
      }
    };
    client.onClose?.().then?.(() => guestClients.delete(key));
    return entry;
  }

  /**
   * Feed a guest connection's outbound wayland bytes into Greenfield.
   * @param {number|string} clientId  the guest ctx vfd_id
   * @param {Uint8Array} buffer       raw wayland wire bytes (4-byte aligned)
   * @param {Uint8Array[]} fds        shm fds as live Uint8Array views over guest mem
   * @param {(reply: Uint8Array, fds?: Uint8Array[]) => void} replyTo  sink for
   *   server→client bytes (and any server→client fd payloads, e.g. the keymap).
   */
  function feedFromGuest(clientId, buffer, fds, replyTo) {
    const { client } = guestClientFor(clientId, replyTo);
    // Greenfield reads the wire as a Uint32Array (wayland messages are u32-
    // aligned). Copy to a fresh, 4-aligned ArrayBuffer to be safe.
    const aligned = buffer.byteLength % 4 === 0 ? buffer : padTo4(buffer);
    const u32 = new Uint32Array(
      aligned.buffer.slice(aligned.byteOffset, aligned.byteOffset + aligned.byteLength),
    );
    try {
      client.connection.message({ buffer: u32, fds: fds || [] });
    } catch (e) {
      console.error(`[wayland] feedFromGuest message() failed for client=${clientId}`, e);
    }
  }

  /** @type {WaylandCompositor} */
  const compositor = {
    session,
    launchWebApp(url) {
      const launcher = createAppLauncher(session, "web");
      const u = url instanceof URL ? url : new URL(url, document.baseURI);
      return launcher.launch(u);
    },
    windows() {
      const out = new Map();
      for (const [key, rec] of surfaces) if (rec.win) out.set(key, rec.win);
      return out;
    },
    feedFromGuest,
    setPushIn(fn) {
      pushIn = fn;
      if (wlDebug) console.debug(`[wayland] setPushIn installed=${!!fn}`);
    },
    // Bracket a guest SEND round-trip. While open (feedDepth>0), server→client
    // bytes Greenfield emits ride the synchronous `replyTo` SAB slot; the worker
    // is blocked awaiting them. kernel-service's onOut opens this around the
    // whole feed + deferred-flush drain (configure rides the same round-trip),
    // then closes it so later unsolicited events go async via `pushIn`.
    beginGuestSend() {
      feedDepth++;
    },
    endGuestSend() {
      if (feedDepth > 0) feedDepth--;
    },
    /** Forward pointer motion to a guest surface (input + nudges a repaint).
     *  Targets the first mapped surface if no key given. */
    pointerMove(x, y, key) {
      for (const [k, rec] of surfaces) {
        if (key && k !== key) continue;
        if (rec.cs) {
          try {
            // Activate first so the surface is focused (the Wayland security
            // model only delivers pointer events to the focused surface), then
            // move — wl-eyes repaints + commits, giving Greenfield a fresh frame.
            session.userShell.actions.activateSurface?.(rec.cs);
            session.userShell.actions.pointerMotion(rec.cs, x, y);
          } catch (e) {
            console.debug("[wayland] pointerMotion failed", String(e));
          }
          return true;
        }
      }
      return false;
    },
  };
  return compositor;
}

// --- server→client fd passing (the keymap-fd carrier) ----------------------
//
// Greenfield calls `client.userData.inputOutput.mkstempMmap(blob)` to allocate a
// memory-backed fd it then sends to the client (e.g. wl_keyboard.keymap). The
// returned object's `.fd` is what gets marshalled into the wire message's `fds`
// array. For a guest client we can't hand back a real fd here — the fd must
// become a host→guest virtio_wl vfd delivered over SCM_RIGHTS. So mkstempMmap
// returns a CARRIER tagging the blob's bytes; onFlush lifts those bytes out
// (guestFdPayload) and the worker materializes the vfd. The carrier still
// satisfies Greenfield's InputOutputFD shape (write/read/close) so any code that
// touches it post-send doesn't crash, but the bytes are captured at creation.

const GUEST_FD_TAG = Symbol("cb-guest-fd");

/** Build the per-client InputOutput facility Greenfield needs for fd passing. */
function makeGuestInputOutput() {
  return {
    async mkstempMmap(data) {
      const bytes = new Uint8Array(await data.arrayBuffer());
      return makeCarrier(bytes);
    },
    // mkfifo/wrapFD aren't exercised by the toytoolkit keymap path; provide
    // minimal stubs so a future fd-passing event doesn't hit an undefined.
    async mkfifo() {
      throw new Error("[wayland] mkfifo unsupported for guest clients");
    },
    wrapFD(fd) {
      if (fd instanceof Uint8Array) return makeCarrier(fd);
      throw new Error("[wayland] wrapFD unsupported for guest clients");
    },
  };
}

/** A carrier that doubles as both the InputOutputFD and its own `.fd` value, so
 *  whichever Greenfield marshals (it pushes `shmFD.fd`) we can still recognize. */
function makeCarrier(bytes) {
  const carrier = {
    [GUEST_FD_TAG]: bytes,
    async write() {},
    async read() {
      return new Blob([bytes]);
    },
    async readBlob() {
      return new Blob([bytes]);
    },
    async readStream() {
      return new Blob([bytes]).stream();
    },
    async close() {},
  };
  // `.fd` is the value marshalled into the wire `fds` array. Point it back at the
  // carrier so guestFdPayload can lift the bytes whether Greenfield kept the
  // carrier or its `.fd`.
  carrier.fd = carrier;
  return carrier;
}

/** Extract the keymap bytes from a marshalled server→client fd, or null. */
function guestFdPayload(fd) {
  if (fd && fd[GUEST_FD_TAG]) return fd[GUEST_FD_TAG];
  if (fd && fd.fd && fd.fd[GUEST_FD_TAG]) return fd.fd[GUEST_FD_TAG];
  return null;
}

/** Pad a Uint8Array up to a 4-byte boundary (wayland messages are u32-aligned;
 *  a well-formed guest stream already is, this is belt-and-braces). */
function padTo4(buf) {
  const padded = new Uint8Array((buf.byteLength + 3) & ~3);
  padded.set(buf);
  return padded;
}

/**
 * @param {SurfaceRecord} record
 * @param {{ bitmap: ImageBitmap, width: number, height: number }} content
 */
function paintSurface(record, content) {
  const { bitmap, width, height } = content;
  const w = width || bitmap.width;
  const h = height || bitmap.height;
  const { canvas, ctx, win } = record;
  if (!canvas || !ctx) return;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    // Grow the window body to fit the surface's native pixel size on first
    // real frame (the 320×240 mount default is a placeholder).
    if (win) {
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
    }
  }
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0);
}
