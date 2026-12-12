import {
  domCodeToLinux,
  type KernelInstance,
  type ShmFile,
} from "../../../../vendor/unkernel/dist/web.mjs";
import {
  createEngine,
  createStreamLink,
  ROLE_TOPLEVEL,
  ROLE_POPUP,
  ROLE_CURSOR,
  ROLE_SUBSURFACE,
  ROLE_NONE,
} from "../../../../vendor/unkernel/wland/engine.mjs";
import {
  buildWaylandSelectionMap,
  CLIPBOARD_PIPE_TIMEOUT_MS,
  clipboardDataTransferables,
  readNegotiatedSelection,
  sanitizeClipboardData,
} from "../wayland/clipboard.ts";
import { gpuDamageRects, toStraightAlpha, type GpuImageRead } from "./wland-scene.ts";
import { WlandDisplay } from "./wland-display.ts";
import { unkernelLog } from "./debug.ts";
import type { LayerCommit } from "./wland-display.ts";
import {
  clientDrawsDecorations,
  clientDisplayTitle,
  type WindowGeometry,
  type DecorationMode,
  shouldMapToplevel,
} from "../wayland/map-policy.ts";
import { damageRects, domKeyToCode, type PageToWl, type WlToPage } from "./wayland-protocol.ts";

type Event =
  | { type: "decoration"; conn: number; surface: number; decorated: boolean }
  | { type: "app-id"; conn: number; surface: number; appId: string }
  | {
      type: "size-limits";
      conn: number;
      surface: number;
      minW: number;
      minH: number;
      maxW: number;
      maxH: number;
    }
  | { type: "maximize"; conn: number; surface: number; maximized: boolean }
  | { type: "fullscreen"; conn: number; surface: number; fullscreen: boolean }
  | { type: "move"; conn: number; surface: number }
  | { type: "minimize"; conn: number; surface: number; minimized: boolean }
  | { type: "attention"; conn: number; surface: number; requested: boolean }
  | { type: "focus"; conn: number; surface: number }
  | { type: "resize"; conn: number; surface: number; edges: number }
  | { type: "title"; conn: number; surface: number; title: string }
  | {
      type: "cursor";
      conn: number;
      surface: number;
      cursor: string;
      hotspotX: number;
      hotspotY: number;
    }
  | { type: "destroy"; conn: number; surface: number }
  | { type: "surface"; conn: number; surface: number; role: number; root: number }
  | { type: "selection"; conn: number; mimes?: readonly string[]; dataControl?: boolean }
  | { type: "disconnect"; conn: number }
  | { type: "configure"; conn: number; surface: number; width: number; height: number }
  | { type: "acked"; conn: number; surface: number; serial: number; width: number; height: number }
  | { type: "position"; conn: number; surface: number; x: number; y: number; z: number }
  | {
      type: "commit";
      geometry: WindowGeometry;
      parent: number;
      z: number;
      logicalWidth: number;
      logicalHeight: number;
      maximized: boolean;
      fullscreen: boolean;
      conn: number;
      surface: number;
      root: number;
      role: number;
      x: number;
      y: number;
      format: string;
      width: number;
      height: number;
      damage: Int32Array;
      pixels: Uint8Array;
      /** Format "gpu": what `gpu.resolve` drew of the client's GPU buffer (an ImageBitmap), or null. */
      image?: unknown;
    };

/** A guest GPU buffer wland names in a commit (its GpuRef): a virgl resource. */
interface GpuBufferRef {
  resource: number;
  /** DRM fourcc */
  format: number;
  /** zwp_linux_buffer_params_v1 flags: 1 is y_invert */
  flags: number;
}
// XRGB8888 and XBGR8888: their fourth byte is undefined, so draw them opaque.
const OPAQUE_FOURCCS = new Set([0x34325258, 0x34324258]);

/**
 * Reads a GPU buffer's picture back as straight RGBA, in this worker. The
 * scene composes surfaces in pixel arrays (wl_shm's model), so a GPU
 * buffer joins it as the rectangles its commit damaged. Null when the
 * image is not a drawable bitmap or this worker cannot draw one.
 */
export function canvasGpuImage(): (
  image: unknown,
  width: number,
  height: number,
) => GpuImageRead | null {
  let canvas: OffscreenCanvas | undefined;
  let context: OffscreenCanvasRenderingContext2D | null = null;
  return (image, width, height) => {
    if (typeof ImageBitmap === "undefined" || !(image instanceof ImageBitmap)) return null;
    if (typeof OffscreenCanvas === "undefined") return null;
    if (!canvas) {
      canvas = new OffscreenCanvas(width, height);
      context = canvas.getContext("2d", { willReadFrequently: true });
    }
    if (!context) return null;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = context;
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(image, 0, 0, width, height);
    return (x, y, w, h) => ctx.getImageData(x, y, w, h).data;
  };
}

export async function attachWland(
  vm: KernelInstance,
  port: MessagePort,
  makeEngine = createEngine,
  // `[linux-unkernel-wayland]`: surface open, destroy, bind and visibility.
  logWayland = unkernelLog("wayland", false),
  drawGpuImage?: (image: unknown, width: number, height: number) => GpuImageRead | null,
) {
  const readGpuImage = drawGpuImage ?? canvasGpuImage();
  const shm = vm.shm;
  if (!shm || !vm.vsock) throw Error("Wayland requires vsock and kwshm");
  const listener = vm.vsock.listen(1023);
  const surfaces = new Map<string, string | undefined>();
  const acked = new Set<string>();

  const cursors = new Map<
    string,
    { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> }
  >();
  const hotspots = new Map<number, { surface: number; hotspotX: number; hotspotY: number }>();
  const metadata = new Map<
    string,
    {
      title?: string;
      appId?: string;
      mode?: DecorationMode;
      csd?: boolean;
      floatingCsd?: boolean;
      minimized?: boolean;
      unmapped?: boolean;
      initialRequests?: Map<string, WlToPage>;
      limits?: Extract<WlToPage, { w: "size-limits" }>;
    }
  >();
  const displays = new Map<number, WlandDisplay>();
  function display(conn: number) {
    let d = displays.get(conn);
    if (!d) {
      d = new WlandDisplay((surface) => {
        send({ w: "drawn", id: String(conn) + "-" + String(surface) });
      });
      displays.set(conn, d);
    }
    return d;
  }
  let hoverView = "";
  let hover = "",
    focus = "",
    buttons = 0,
    selection = 0;
  const shiftHeld = new Set<number>();
  let synthShift = false;
  const KEY_LEFTSHIFT = 42;
  const KEY_RIGHTSHIFT = 54;
  function clearSynthShift(conn: number, time: number) {
    if (!synthShift) return;
    synthShift = false;
    engine.key(conn, time, KEY_LEFTSHIFT, false);
  }
  let requestTick = () => {};
  function send(m: WlToPage, transfer: Transferable[] = []) {
    port.postMessage(m, transfer);
  }
  function remove(id: string) {
    if (surfaces.delete(id)) {
      logWayland("destroy", id);
      send({ w: "destroy", id });
    }
    acked.delete(id);
    metadata.delete(id);
    const [c, n] = id.split("-").map(Number);
    if (c !== undefined && n !== undefined) displays.get(c)?.remove(n);
    cursors.delete(id);
    if (hover === id) {
      hover = "";
      buttons = 0;
    }
    if (focus === id) {
      focus = "";
      shiftHeld.clear();
      synthShift = false;
    }
  }
  // attach(NULL) + commit: wland reports role none and keeps the surface.
  // Close the page window (or popup) now; the next commit with content opens
  // it again, with the title and limits kept in its metadata.
  function unmap(id: string) {
    metadata.get(id)?.initialRequests?.delete("attention");
    if (!surfaces.delete(id)) return;
    logWayland("unmap", id);
    send({ w: "destroy", id });
    const m = metadata.get(id);
    if (m) {
      delete m.csd;
      m.unmapped = true;
    } else {
      metadata.set(id, { unmapped: true });
    }
    const [c, n] = id.split("-").map(Number);
    if (c !== undefined && n !== undefined) displays.get(c)?.remove(n);
    if (hover === id) {
      hover = "";
      buttons = 0;
    }
    if (focus === id) focus = "";
  }
  function showCursor(conn: number) {
    const hotspot = hotspots.get(conn);
    const image = hotspot && cursors.get(String(conn) + "-" + String(hotspot.surface));
    if (image) send({ w: "cursor", image, hotspotX: hotspot.hotspotX, hotspotY: hotspot.hotspotY });
  }
  function event(e: Event) {
    const id = "surface" in e ? String(e.conn) + "-" + String(e.surface) : "";
    function meta() {
      let m = metadata.get(id);
      if (!m) {
        m = {};
        metadata.set(id, m);
      }
      return m;
    }
    function request(message: WlToPage) {
      if (surfaces.has(id)) send(message);
      else (meta().initialRequests ??= new Map()).set(message.w, message);
    }
    switch (e.type) {
      case "decoration":
        meta().mode = e.decorated ? "server" : "client";
        delete meta().floatingCsd;
        if (surfaces.has(id)) {
          meta().csd = !e.decorated;
          send({ w: "decoration", id, clientDecorated: !e.decorated });
        }
        break;
      case "app-id":
        meta().appId = e.appId;
        break;
      case "size-limits": {
        const limits = {
          w: "size-limits" as const,
          id,
          minWidth: e.minW,
          minHeight: e.minH,
          maxWidth: e.maxW,
          maxHeight: e.maxH,
        };
        meta().limits = limits;
        if (surfaces.has(id)) send(limits);
        break;
      }
      case "maximize":
        request({ w: "maximize", id, on: e.maximized });
        break;
      case "fullscreen":
        request({ w: "fullscreen", id, on: e.fullscreen });
        break;
      case "minimize":
        meta().minimized = e.minimized;
        request({ w: "minimize", id, on: e.minimized });
        break;
      case "attention":
        request({ w: "attention", id, on: e.requested });
        break;
      case "focus":
        if (surfaces.has(id)) send({ w: "focus-request", id });
        break;
      case "move":
        send({ w: e.type, id });
        break;
      case "resize":
        send({ w: "resize-request", id, edges: e.edges });
        break;

      case "selection": {
        const current = ++selection;
        if (!e.conn) break;
        if (engine.selectionBridged() === false) break;
        const offered = e.mimes?.length ? e.mimes : engine.selection().mimes;
        if (!offered.length) break;
        const dataControl = Boolean(e.dataControl ?? engine.selection().dataControl);
        void readNegotiatedSelection(offered, (mime, maxBytes) =>
          engine.readSelection(mime, { maxBytes, timeout: CLIPBOARD_PIPE_TIMEOUT_MS }),
        )
          .then((data) => {
            if (current !== selection || !data) return;
            const { payload, transfer } = clipboardDataTransferables(data);
            send(
              { w: "selection", ...payload, ...(dataControl ? { dataControl: true } : {}) },
              transfer,
            );
          })
          .catch((err: unknown) => {
            console.debug("[linux] Wayland selection", err);
          });
        break;
      }
      case "cursor":
        hotspots.set(e.conn, e);
        if (e.surface) showCursor(e.conn);
        else send({ w: "cursor", name: e.cursor });
        requestTick();
        break;
      case "title":
        meta().title = clientDisplayTitle(e);
        if (surfaces.has(id)) send({ w: "title", id, title: clientDisplayTitle(e) });
        break;
      case "destroy":
        remove(id);
        break;
      case "surface":
        if (e.role === ROLE_NONE) unmap(id);
        break;
      case "disconnect":
        for (const key of [...surfaces.keys(), ...metadata.keys(), ...cursors.keys()])
          if (key.startsWith(String(e.conn) + "-")) remove(key);
        hotspots.delete(e.conn);
        displays.get(e.conn)?.clear();
        displays.delete(e.conn);
        break;
      case "configure":
        if (surfaces.has(id)) send({ w: "configure", id, width: e.width, height: e.height });
        break;
      case "acked":
        if (surfaces.has(id)) acked.add(id);
        break;
      case "position": {
        displays.get(e.conn)?.position(e.surface, e.x, e.y, e.z);
        const parent = surfaces.get(id);
        if (parent) {
          const root = Number(parent.split("-")[1]),
            origin = display(e.conn).views.get(root)?.box;
          send({
            w: "open",
            id,
            kind: "popup",
            parent,
            x: e.x - (origin?.x ?? 0),
            y: e.y - (origin?.y ?? 0),
          });
        }
        break;
      }
      case "commit": {
        // A GPU buffer (the client rendered with virgl) arrives drawn as
        // `image`; null when it could not be, which keeps the last content.
        // Window/popup/subsurface GPU commits stay GPU-resident via drawImage
        // on a per-layer OffscreenCanvas (avoiding synchronous getImageData).
        const directGpu =
          !drawGpuImage &&
          e.format === "gpu" &&
          e.role !== ROLE_CURSOR &&
          typeof OffscreenCanvas !== "undefined" &&
          typeof ImageBitmap !== "undefined" &&
          e.image instanceof ImageBitmap &&
          e.width > 0 &&
          e.height > 0;
        const read =
          !directGpu && e.format === "gpu" && e.image != null && e.width > 0 && e.height > 0
            ? readGpuImage(e.image, e.width, e.height)
            : null;
        if ((!directGpu && e.format !== "rgba" && !read) || e.width <= 0 || e.height <= 0) {
          if (e.role !== ROLE_CURSOR) displays.get(e.conn)?.frameRequested(e.surface);
          return;
        }
        if (e.role === ROLE_CURSOR) {
          if (e.width > 256 || e.height > 256) return;
          const rects = read
            ? gpuDamageRects(e.width, e.height, e.damage, read)
            : damageRects(e.width, e.height, e.damage, e.pixels);
          let image = cursors.get(id);
          if (!image || image.width !== e.width || image.height !== e.height) {
            image = {
              width: e.width,
              height: e.height,
              data: new Uint8ClampedArray(e.width * e.height * 4),
            };
            cursors.set(id, image);
          }
          for (const r of rects) {
            toStraightAlpha(r.data);
            for (let row = 0; row < r.h; row++)
              image.data.set(
                r.data.subarray(row * r.w * 4, (row + 1) * r.w * 4),
                ((r.y + row) * e.width + r.x) * 4,
              );
          }
          if (hotspots.get(e.conn)?.surface === e.surface) showCursor(e.conn);
          requestTick();
          return;
        }
        if (
          ![ROLE_TOPLEVEL, ROLE_POPUP, ROLE_SUBSURFACE].includes(e.role) ||
          e.width * e.height > 16777216
        )
          return;
        const d = display(e.conn);
        const layer: LayerCommit = {
          ...e,
          logicalWidth: e.logicalWidth || e.width,
          logicalHeight: e.logicalHeight || e.height,
        };
        if (directGpu) {
          if (!d.commitGpu(layer, e.image as ImageBitmap, e.damage)) {
            d.frameRequested(e.surface);
            return;
          }
        } else {
          const rects = read
            ? gpuDamageRects(e.width, e.height, e.damage, read)
            : damageRects(e.width, e.height, e.damage, e.pixels);
          d.commit(layer, rects);
        }
        if (e.role === ROLE_SUBSURFACE) {
          const owner = d.owner(e.surface);
          if (owner !== undefined) d.paint(owner);
          d.frameRequested(e.surface);
          return;
        }
        const m = meta(),
          popup = e.role === ROLE_POPUP;
        if (
          !popup &&
          !surfaces.has(id) &&
          !shouldMapToplevel({ title: m.title ?? "", bufferWidth: e.width, bufferHeight: e.height })
        )
          return;
        const detected = clientDrawsDecorations(
          m.mode,
          e.geometry,
          layer.logicalWidth,
          layer.logicalHeight,
        );
        // A maximized GTK surface drops its shadow. Preserve the last floating
        // result. On a cold maximized map where no geometry hint is available,
        // wland gives decoration ownership to the client until it negotiates SSD.
        const floating = !e.maximized && !e.fullscreen;
        if (detected || (floating && m.floatingCsd === undefined)) m.floatingCsd = detected;
        const csd = !popup && (m.floatingCsd ?? m.mode !== "server");
        const geom =
          csd && e.geometry.width > 0 && e.geometry.height > 0
            ? e.geometry
            : { x: e.x, y: e.y, width: layer.logicalWidth, height: layer.logicalHeight };
        if (geom.width * geom.height > 16777216) return;
        const changed = d.viewport(e.surface, geom);
        if (!surfaces.has(id)) {
          const parent = popup ? String(e.conn) + "-" + String(e.root) : undefined;
          const remap = !popup && Boolean(m.unmapped);
          delete m.unmapped;
          surfaces.set(id, parent);
          const origin = popup ? d.views.get(e.root)?.box : undefined;
          logWayland(
            "open",
            id,
            popup ? "popup" : "toplevel",
            `${String(geom.width)}x${String(geom.height)}`,
          );
          send({
            w: "open",
            id,
            kind: popup ? "popup" : "toplevel",
            parent,
            x: e.x - (origin?.x ?? 0),
            y: e.y - (origin?.y ?? 0),
            clientDecorated: csd,
            title: m.title ?? "",
            width: geom.width,
            height: geom.height,
            ...(remap ? { remap: true as const } : {}),
          });
          if (m.limits) send(m.limits);
          for (const request of m.initialRequests?.values() ?? []) send(request);
          delete m.initialRequests;
        } else if (m.csd !== csd && !popup) send({ w: "decoration", id, clientDecorated: csd });
        m.csd = csd;
        const ack = acked.delete(id);
        if (changed || ack)
          send({ w: "frame", id, width: geom.width, height: geom.height, rects: [] });
        d.paint(e.surface);
        d.frameRequested(e.surface);
        break;
      }
    }
  }
  // With a GPU renderer, wland offers clients linux-dmabuf in front of the
  // relay's virtgpu buffers, so guest GL apps render with virgl on the host
  // GPU; without one they fall back to wl_shm (Mesa's llvmpipe).
  const gpu = vm.gl?.gpu;
  const engine = await makeEngine({
    link: createStreamLink(listener),
    gpu: gpu && {
      resolve: (ref: GpuBufferRef) =>
        gpu.image(ref.resource, {
          flipY: (ref.flags & 1) !== 0,
          opaque: OPAQUE_FOURCCS.has(ref.format),
        }),
      release: (image: unknown) => {
        if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
      },
    },
    rgba: true,
    decorations: "server",
    buffers: {
      open: ({ id }: { id: number }) => shm.openId(id),
      close: (file: ShmFile) => file.close(),
      view: (file: ShmFile, offset: number, length: number) =>
        file.inPlace ? file.views(offset, length) : null,
      read: async (file: ShmFile, offset: number, dst: Uint8Array) => {
        dst.set(await file.read(offset, dst.length));
      },
    },
    onEvent: event,
  }).catch((err: unknown) => {
    listener.close();
    throw err;
  });
  engine.setOutput(1024, 768);
  engine.setBounds(1024, 768);
  engine.start();
  // Frame callbacks run on engine.tick. A display-paced view ticks when the
  // page says its frame came due; a view the browser presents itself is
  // ticked by this worker's own clock while it is visible, so a busy page
  // never holds the guest's frames back.
  let lastTick: number | undefined;
  function tick() {
    const now = performance.now();
    engine.tick(now, lastTick !== undefined && now - lastTick < 250 ? now - lastTick : 0);
    lastTick = now;
  }
  const frame: (fn: () => void) => void =
    typeof self.requestAnimationFrame === "function"
      ? (fn) => {
          self.requestAnimationFrame(fn);
        }
      : (fn) => {
          setTimeout(fn, 16);
        };
  // One tick on the worker's next frame, for input and cursor updates the
  // engine holds until a tick (pointer motion is coalesced there, and animated
  // cursors advance via cursor-surface frame callbacks).
  let tickQueued = false;
  requestTick = () => {
    if (tickQueued) return;
    tickQueued = true;
    frame(() => {
      tickQueued = false;
      tick();
    });
  };
  let selfPaced = false;
  function selfPacedFrame() {
    selfPaced = false;
    let any = false;
    for (const d of displays.values())
      for (const surface of d.unpaced()) {
        const v = d.views.get(surface);
        if (v) v.ready = true;
        d.paint(surface);
        any = true;
      }
    if (!any) return;
    tick();
    paceUnpaced();
  }
  function paceUnpaced() {
    if (selfPaced) return;
    for (const d of displays.values())
      for (const _ of d.unpaced()) {
        selfPaced = true;
        frame(selfPacedFrame);
        return;
      }
  }
  port.onmessage = ({ data: m }: MessageEvent<PageToWl>) => {
    if (m.w === "selection") {
      const data = sanitizeClipboardData({ text: m.text, html: m.html, mimes: m.mimes });
      if (!data) {
        engine.setSelection(null);
        return;
      }
      engine.setSelection(buildWaylandSelectionMap(data));
      return;
    }
    if (m.w === "output") {
      engine.setOutput(m.width, m.height);
      engine.setBounds(m.width, m.height);
      return;
    }
    if (m.w === "visible") {
      const visible = new Set(m.ids);
      for (const [conn, d] of displays)
        for (const [surface, v] of d.views) {
          const present = visible.has(String(conn) + "-" + String(surface));
          if (v.visible === present) continue;
          v.visible = present;
          engine.setVisible(conn, surface, present);
          logWayland(present ? "shown" : "hidden", String(conn) + "-" + String(surface));
          if (present && v.target && !v.target.paced) v.ready = true;
          if (present) d.paint(surface);
        }
      paceUnpaced();
      return;
    }
    if (m.w === "due") {
      const due = new Set(m.ids);
      let ticked = false;
      // A due is a credit: it may arrive before the "visible" that follows
      // a restore, so a hidden view keeps it and paints when it is shown.
      for (const [conn, d] of displays)
        for (const [surface, v] of d.views) {
          if (!due.has(String(conn) + "-" + String(surface))) continue;
          v.ready = true;
          if (!v.visible) continue;
          d.paint(surface);
          ticked = true;
        }
      if (ticked) tick();
      return;
    }
    if (!surfaces.has(m.id)) return;
    const [conn = 0, surface = 0] = m.id.split("-").map(Number);
    const time = performance.now();
    switch (m.w) {
      case "bind":
        display(conn).bind(m, surface);
        logWayland("bind", m.id, m.displayPaced ? "display-paced" : "self-paced");
        paceUnpaced();
        break;
      case "blur":
        if (focus === m.id) {
          clearSynthShift(conn, time);
          shiftHeld.clear();
          engine.keyboardLeave(conn);
          focus = "";
        }
        break;
      case "leave":
        if (hoverView === m.id) {
          engine.pointerLeave(conn);
          hoverView = "";
          hover = "";
        }
        break;
      case "position":
        engine.setWindowPosition(conn, surface, m.x, m.y);
        break;
      case "focus":
      case "key":
        if (metadata.get(m.id)?.minimized) engine.setMinimized(conn, surface, false);
        if (focus !== m.id) {
          if (focus) {
            const prevConn = Number(focus.split("-")[0]);
            clearSynthShift(prevConn, time);
            shiftHeld.clear();
            engine.keyboardLeave(prevConn);
          }
          engine.keyboardEnter(conn, surface);
          focus = m.id;
        }
        if (m.w === "key") {
          const direct = domCodeToLinux(m.code);
          if (direct !== undefined) {
            if (m.down) clearSynthShift(conn, time);
            if (direct === KEY_LEFTSHIFT || direct === KEY_RIGHTSHIFT) {
              if (m.down) shiftHeld.add(direct);
              else shiftHeld.delete(direct);
            }
            engine.key(conn, time, direct, m.down);
          } else if (m.key) {
            const fallback = domKeyToCode(m.key);
            const code = fallback ? domCodeToLinux(fallback.code) : undefined;
            if (code !== undefined) {
              if (code === KEY_LEFTSHIFT || code === KEY_RIGHTSHIFT) {
                if (m.down) {
                  clearSynthShift(conn, time);
                  shiftHeld.add(code);
                } else {
                  shiftHeld.delete(code);
                }
                engine.key(conn, time, code, m.down);
              } else {
                if (m.down) {
                  if (fallback?.shift) {
                    if (!shiftHeld.size && !synthShift) {
                      engine.key(conn, time, KEY_LEFTSHIFT, true);
                      synthShift = true;
                    }
                  } else {
                    clearSynthShift(conn, time);
                  }
                }
                engine.key(conn, time, code, m.down);
                if (!m.down && fallback?.shift) clearSynthShift(conn, time);
              }
            }
          }
        }
        break;
      case "pointer": {
        const hit = display(conn).hit(surface, m.x, m.y);
        const target = String(conn) + "-" + String(hit.surface);
        if (hover !== target) {
          if (hover) engine.pointerLeave(Number(hover.split("-")[0]));
          engine.pointerEnter(conn, hit.surface, hit.x, hit.y);
          hover = target;
          hoverView = m.id;
        }
        if (m.kind === "wheel") {
          if (m.dy) {
            const v120 = Math.round(m.dy * 1.2) || Math.sign(m.dy);
            engine.pointerAxis(conn, time, 0, m.dy, v120);
          }
          if (m.dx) {
            const v120 = Math.round(m.dx * 1.2) || Math.sign(m.dx);
            engine.pointerAxis(conn, time, 1, m.dx, v120);
          }
          requestTick();
          break;
        }
        engine.pointerMotion(conn, time, hit.x, hit.y);
        // The engine coalesces motion and sends it on its next tick.
        requestTick();
        for (let i = 0; i < 5; i++) {
          const bit = 1 << i;
          if ((buttons ^ m.buttons) & bit)
            engine.pointerButton(conn, time, 0x110 + i, !!(m.buttons & bit));
        }
        buttons = m.buttons;
        break;
      }
      case "close":
        engine.close(conn, surface);
        break;
      case "resize":
        engine.requestResize(conn, surface, m.width, m.height);
        break;
      case "popup-dismiss":
        engine.popupDismiss(conn, surface);
        break;
    }
  };
  port.onmessageerror = () => {
    console.warn("[linux] Wayland worker port messageerror");
  };
  return () => {
    for (const d of displays.values()) d.clear();
    displays.clear();
    acked.clear();
    metadata.clear();
    selection++;
    port.close();
    listener.close();
    engine.dispose();
  };
}
