// Run in a fresh desktop with no guest connected (see docs/linux.md).
import { APPS } from "../../sdk/system/apps.ts";
import { getWaylandCompositor } from "../../sdk/platform/vendors/wayland/compositor.ts";
import { waylandWindowHost } from "../../sdk/lib/linux/internal/wayland-window-host.ts";

function stringWords(text: string) {
  const bytes = new TextEncoder().encode(text + "\0");
  const words = new Uint32Array(Math.ceil(bytes.length / 4));
  new Uint8Array(words.buffer).set(bytes);
  return [bytes.length, ...words];
}

export async function runGpuClient(count = 120) {
  if (!Object.keys(APPS).length) throw new Error("Wait for the desktop to finish starting");
  const compositor = await getWaylandCompositor(waylandWindowHost);
  const client = "gpu-demo-" + crypto.randomUUID();
  const send = (object: number, opcode: number, args: number[], fds: ImageBitmap[] = []) => {
    const words = Uint32Array.of(object, (((2 + args.length) * 4) << 16) | opcode, ...args);
    compositor.feedFromGuest(client, new Uint8Array(words.buffer), fds);
  };
  const globals = new Map<string, number>();
  const ready = Promise.withResolvers<undefined>();
  compositor.setPushIn((id, bytes) => {
    if (id !== client) return;
    const wire = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 0; offset < bytes.length; ) {
      const object = wire.getUint32(offset, true);
      const opcode = wire.getUint16(offset + 4, true);
      const size = wire.getUint16(offset + 6, true);
      if (size < 8 || offset + size > bytes.length) throw new Error("Invalid Wayland event size");
      if (object === 2 && opcode === 0) {
        const length = wire.getUint32(offset + 12, true);
        const name = new TextDecoder().decode(bytes.subarray(offset + 16, offset + 15 + length));
        globals.set(name, wire.getUint32(offset + 8, true));
      }
      if (object === 3) ready.resolve(undefined);
      if (object >= 10 && opcode === 0) send(object, 0, []); // wl_buffer.release → destroy
      if (object === 7 && opcode === 0) send(7, 0, [wire.getUint32(offset + 8, true)]); // pong
      offset += size;
    }
  });
  const producer = new Worker(new URL("./gpu-producer.ts", import.meta.url), { type: "module" });
  try {
    send(1, 1, [2]); // get_registry
    send(1, 0, [3]); // sync
    await ready.promise;
    for (const [name, id] of [
      ["wl_compositor", 4],
      ["wl_shell", 5],
      ["web_bitmapbuf_factory", 8],
    ] as const) {
      const global = globals.get(name);
      if (global === undefined) throw new Error("Missing global " + name);
      send(2, 0, [global, ...stringWords(name), 1, id]);
    }
    send(4, 0, [6]); // create_surface
    send(5, 0, [7, 6]); // get_shell_surface
    send(7, 3, []); // set_toplevel
    send(7, 8, stringWords("External GPU buffers"));
    for (let n = 0; n < count; n++) {
      const bitmap = await new Promise<ImageBitmap>((resolve, reject) => {
        producer.onmessage = ({ data }: MessageEvent<ImageBitmap>) => {
          resolve(data);
        };
        producer.onerror = (event) => {
          reject(new Error(event.message));
        };
        producer.postMessage(n);
      });
      const buffer = 10 + n;
      send(8, 0, [buffer], [bitmap]); // create_buffer(new_id, fd)
      send(6, 1, [buffer, 0, 0]); // attach
      send(6, 2, [0, 0, 320, 180]); // damage
      send(6, 6, []); // commit
      await new Promise(requestAnimationFrame);
    }
    return {
      close: () => {
        compositor.destroyGuestClient(client);
        compositor.setPushIn(null);
      },
    };
  } catch (error) {
    compositor.destroyGuestClient(client);
    compositor.setPushIn(null);
    throw error;
  } finally {
    producer.terminate();
  }
}
