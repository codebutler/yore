import {
  domCodeToLinux,
  type KernelInstance,
  type ShmFile,
} from "../../../../vendor/unkernel/dist/web.mjs";
import {
  createEngine,
  createStreamLink,
  readSelectionText,
  setSelectionText,
  ROLE_TOPLEVEL,
  ROLE_POPUP,
  ROLE_CURSOR,
} from "../../../../vendor/unkernel/wland/engine.mjs";
import { shouldMapToplevel } from "../wayland/map-policy.ts";
import { damageRects, type PageToWl, type WlToPage } from "./wayland-protocol.ts";

type Event =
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
  | { type: "selection" | "disconnect"; conn: number }
  | { type: "configure"; conn: number; surface: number; width: number; height: number }
  | { type: "position"; conn: number; surface: number; x: number; y: number }
  | {
      type: "commit";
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
    };

export async function attachWland(vm: KernelInstance, port: MessagePort) {
  const shm = vm.shm;
  if (!shm || !vm.vsock) throw Error("Wayland requires vsock and kwshm");
  const listener = vm.vsock.listen(1023);
  const surfaces = new Map<string, string | undefined>();
  const titles = new Map<string, string>();
  const cursors = new Map<
    string,
    { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> }
  >();
  const hotspots = new Map<number, { surface: number; hotspotX: number; hotspotY: number }>();
  let timer: ReturnType<typeof setInterval> | undefined,
    hover = "",
    focus = "",
    buttons = 0,
    selection = 0;
  function send(m: WlToPage, transfer: Transferable[] = []) {
    port.postMessage(m, transfer);
  }
  function remove(id: string) {
    if (surfaces.delete(id)) send({ w: "destroy", id });
    titles.delete(id);
    cursors.delete(id);
    if (hover === id) {
      hover = "";
      buttons = 0;
    }
    if (focus === id) focus = "";
    if (!surfaces.size) {
      clearInterval(timer);
      timer = undefined;
    }
  }
  function showCursor(conn: number) {
    const hotspot = hotspots.get(conn);
    const image = hotspot && cursors.get(String(conn) + "-" + String(hotspot.surface));
    if (image) send({ w: "cursor", image, hotspotX: hotspot.hotspotX, hotspotY: hotspot.hotspotY });
  }
  function event(e: Event) {
    const id = "surface" in e ? String(e.conn) + "-" + String(e.surface) : "";
    switch (e.type) {
      case "selection": {
        const current = ++selection;
        if (e.conn)
          void readSelectionText(engine)
            .then((text: string | null) => {
              if (current === selection && text !== null) send({ w: "selection", text });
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
        break;
      case "title":
        titles.set(id, e.title);
        if (surfaces.has(id)) send({ w: "title", id, title: e.title });
        break;
      case "destroy":
        remove(id);
        break;
      case "disconnect":
        for (const key of [...surfaces.keys(), ...titles.keys(), ...cursors.keys()])
          if (key.startsWith(String(e.conn) + "-")) remove(key);
        hotspots.delete(e.conn);
        break;
      case "configure":
        if (surfaces.has(id)) send({ w: "configure", id, width: e.width, height: e.height });
        break;
      case "position": {
        const parent = surfaces.get(id);
        if (parent) send({ w: "open", id, kind: "popup", parent, x: e.x, y: e.y });
        break;
      }
      case "commit": {
        if (e.format !== "rgba" || e.width <= 0 || e.height <= 0) return;
        const rects = damageRects(e.width, e.height, e.damage, e.pixels);
        if (e.role === ROLE_CURSOR) {
          if (e.width > 256 || e.height > 256) return;
          let image = cursors.get(id);
          if (!image || image.width !== e.width || image.height !== e.height) {
            image = {
              width: e.width,
              height: e.height,
              data: new Uint8ClampedArray(e.width * e.height * 4),
            };
            cursors.set(id, image);
          }
          for (const r of rects)
            for (let row = 0; row < r.h; row++)
              image.data.set(
                r.data.subarray(row * r.w * 4, (row + 1) * r.w * 4),
                ((r.y + row) * e.width + r.x) * 4,
              );
          if (hotspots.get(e.conn)?.surface === e.surface) showCursor(e.conn);
          return;
        }
        if (e.role !== ROLE_TOPLEVEL && e.role !== ROLE_POPUP) return;
        if (!surfaces.has(id)) {
          if (
            e.role === ROLE_TOPLEVEL &&
            !shouldMapToplevel({
              title: titles.get(id) ?? "",
              bufferWidth: e.width,
              bufferHeight: e.height,
            })
          )
            return;
          const popup = e.role === ROLE_POPUP,
            parent = popup ? String(e.conn) + "-" + String(e.root) : undefined;
          surfaces.set(id, parent);
          send({ w: "open", id, kind: popup ? "popup" : "toplevel", parent, x: e.x, y: e.y });
          const title = titles.get(id);
          if (title) send({ w: "title", id, title });
          timer ??= setInterval(() => {
            engine.tick(performance.now(), 16);
          }, 16);
        }
        send(
          { w: "frame", id, width: e.width, height: e.height, rects },
          rects.map((r) => r.data.buffer),
        );
        break;
      }
    }
  }
  const engine = await createEngine({
    link: createStreamLink(listener),
    rgba: true,
    decorations: "server",
    buffers: {
      open: ({ id }: { id: number }) => shm.openId(id),
      close: (file: ShmFile) => file.close(),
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
  port.onmessage = ({ data: m }: MessageEvent<PageToWl>) => {
    if (m.w === "selection") {
      setSelectionText(engine, m.text);
      return;
    }
    if (!surfaces.has(m.id)) return;
    const [conn, surface] = m.id.split("-").map(Number);
    const time = performance.now();
    switch (m.w) {
      case "focus":
      case "key":
        if (focus !== m.id) {
          if (focus) engine.keyboardLeave(Number(focus.split("-")[0]));
          engine.keyboardEnter(conn, surface);
          focus = m.id;
        }
        if (m.w === "key") {
          const code = domCodeToLinux(m.code);
          if (code !== undefined) engine.key(conn, time, code, m.down);
        }
        break;
      case "pointer": {
        if (hover !== m.id) {
          if (hover) engine.pointerLeave(Number(hover.split("-")[0]));
          engine.pointerEnter(conn, surface, m.x, m.y);
          hover = m.id;
        }
        engine.pointerMotion(conn, time, m.x, m.y);
        for (let i = 0; i < 5; i++) {
          const bit = 1 << i;
          if ((buttons ^ m.buttons) & bit)
            engine.pointerButton(conn, time, 0x110 + i, !!(m.buttons & bit));
        }
        buttons = m.buttons;
        if (m.dy) engine.pointerAxis(conn, time, 0, m.dy, 0);
        if (m.dx) engine.pointerAxis(conn, time, 1, m.dx, 0);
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
  return () => {
    clearInterval(timer);
    selection++;
    port.close();
    listener.close();
    engine.dispose();
  };
}
