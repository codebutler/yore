import {
  MemoryFs,
  domCodeToLinux,
  type ShmFile,
  type createKernel,
} from "../../../../vendor/unkernel/dist/web.mjs";
import { createEngine, createStreamLink } from "../../../../vendor/unkernel/wland/engine.mjs";

type Kernel = Awaited<ReturnType<typeof createKernel>>;
export async function attachDisplay(vm: Kernel) {
  const assets = new URL("../../../../vendor/unkernel/wland/", import.meta.url);
  const fs = new MemoryFs();
  for (const name of ["wlandr", "DejaVuSansMono.ttf"]) {
    const response = await fetch(new URL(name === "wlandr" ? "wlandr.bin" : name, assets));
    if (!response.ok) throw Error("missing " + name);
    fs.writeFile("/" + name, new Uint8Array(await response.arrayBuffer()), {
      mode: name === "wlandr" ? 0o555 : 0o444,
    });
  }
  fs.writeFile(
    "/fonts.conf",
    "<fontconfig><dir>/opt/display</dir><cachedir>/tmp/fontcache</cachedir></fontconfig>",
  );
  fs.writeFile(
    "/run",
    `#!/bin/sh
export XDG_RUNTIME_DIR=/tmp/wayland WAYLAND_DISPLAY=wayland-0 LANG=C.UTF-8 FONTCONFIG_FILE=/opt/display/fonts.conf
exec "$@"
`,
    { mode: 0o555 },
  );
  await vm.mount("/opt/display", fs, { readOnly: true });
  const shm = vm.shm;
  if (!vm.vsock || !shm) throw Error("Wayland requires vsock and kwshm");
  const listener = vm.vsock.listen(1023);
  async function* connections() {
    for (;;) {
      const stream = await listener.accept();
      if (!stream) return;
      yield stream;
    }
  }
  const frames = new Map<string, { width: number; height: number; data: Uint8ClampedArray }>();
  const titles = new Map<string, string>();
  const engine = await createEngine({
    link: createStreamLink(connections()),
    rgba: true,
    decorations: "server",
    buffers: {
      open: ({ id }: { id: number }) => shm.openId(id),
      close: (file: ShmFile) => file.close(),
      read: async (file: ShmFile, offset: number, dst: Uint8Array) => {
        dst.set(await file.read(offset, dst.length));
      },
    },
    onEvent: (e: {
      conn: number;
      surface: number;
      title: string;
      type: string;
      role: number;
      format: string;
      width: number;
      height: number;
      damage: Int32Array;
      pixels: Uint8Array;
    }) => {
      const id = String(e.conn) + "-" + String(e.surface);
      if (e.type === "title") {
        titles.set(id, e.title);
        self.postMessage({ surface: { id, title: e.title } });
      }
      if (e.type === "destroy") {
        titles.delete(id);
        frames.delete(id);
        self.postMessage({ surface: { id, destroyed: true } });
      }
      if (e.type === "commit" && e.role === 1 && e.format === "rgba") {
        // The RGBA payload packs damaged rectangles tightly in protocol order.
        let frame = frames.get(id);
        if (!frame || frame.width !== e.width || frame.height !== e.height) {
          if (e.width * e.height > 16777216) return;
          frame = {
            width: e.width,
            height: e.height,
            data: new Uint8ClampedArray(4 * e.width * e.height),
          };
          frames.set(id, frame);
        }
        let offset = 0;
        for (let i = 0; i < e.damage.length; i += 4) {
          const x = e.damage[i] ?? -1,
            y = e.damage[i + 1] ?? -1,
            w = e.damage[i + 2] ?? 0,
            h = e.damage[i + 3] ?? 0;
          if (
            x < 0 ||
            y < 0 ||
            w <= 0 ||
            h <= 0 ||
            x + w > e.width ||
            y + h > e.height ||
            offset + 4 * w * h > e.pixels.length
          )
            return;
          for (let row = 0; row < h; row++) {
            frame.data.set(
              e.pixels.subarray(offset, offset + 4 * w),
              4 * ((y + row) * e.width + x),
            );
            offset += 4 * w;
          }
        }
        self.postMessage({ surface: { id, title: titles.get(id), frame } });
      }
    },
  });
  engine.setOutput(640, 400);
  engine.setBounds(640, 400);
  engine.start();
  setInterval(() => {
    engine.tick(performance.now(), 16.67);
  }, 16);
  const relay = await vm.exec("sh", [
    "-c",
    "mkdir -p /tmp/wayland; chmod 700 /tmp/wayland; XDG_RUNTIME_DIR=/tmp/wayland setsid /opt/display/wlandr --link vsock:2:1023 --buffers kwshm --display wayland-0 >/tmp/wland.log 2>&1 </dev/null &",
  ]);
  if (relay.exitCode) throw Error(relay.stderr);
  let focused = "";
  return (id: string, code?: string, down?: boolean) => {
    const [conn, surface] = id.split("-").map(Number);
    if (code === undefined) {
      engine.close(conn, surface);
      return;
    }
    const key = domCodeToLinux(code);
    if (key) {
      if (focused !== id) {
        engine.keyboardEnter(conn, surface);
        focused = id;
      }
      engine.key(conn, performance.now(), key, down);
    }
  };
}
