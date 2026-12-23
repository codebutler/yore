import { expect, test } from "bun:test";
import { cameraReaders } from "./camera-graph.ts";

const part = (id: number, type: string, info: object) => ({
  id,
  type: `PipeWire:Interface:${type}`,
  info,
});
const client = (id: number, props: object) => part(id, "Client", { props });
const node = (id: number, props: object) => part(id, "Node", { state: "running", props });
const link = (id: number, from: number, to: number) =>
  part(id, "Link", { "output-node-id": from, "input-node-id": to });

test("whoever reads a camera is found, and whoever reads a screen is not", () => {
  const dump = [
    { id: 0 },
    client(30, { "pipewire.sec.pid": 700, "application.name": "Something else" }),
    client(31, {
      "pipewire.sec.pid": 500,
      "pipewire.access.portal.app_id": "org.gnome.Snapshot",
    }),
    // It says so itself.
    client(33, {
      "pipewire.sec.pid": 666,
      "pipewire.access.portal.app_id": "org.gnome.Snapshot",
    }),
    client(32, { "pipewire.sec.pid": 800 }),
    node(40, { "media.class": "Video/Source", "device.api": "v4l2" }),
    node(41, { "media.class": "Video/Source", "node.description": "A screen" }),
    node(50, { "media.class": "Stream/Input/Video", "client.id": 30 }),
    node(51, { "media.class": "Stream/Input/Video", "client.id": 31 }),
    node(52, { "media.class": "Stream/Input/Video", "client.id": 32 }),
    node(53, { "media.class": "Stream/Input/Video", "client.id": 33 }),
    link(60, 40, 50),
    // A second one of the same program.
    link(61, 40, 50),
    link(62, 40, 51),
    link(63, 41, 52),
    link(64, 40, 53),
  ];
  expect(cameraReaders(dump, 500)).toEqual([
    { pid: 700 },
    { app: "org.gnome.Snapshot" },
    { pid: 666 },
  ]);
  // Without a portal, whoever it is by its process.
  expect(cameraReaders(dump, 0)).toEqual([{ pid: 700 }, { pid: 500 }, { pid: 666 }]);
  expect(cameraReaders(dump.slice(0, 7), 500)).toEqual([]);
  expect(cameraReaders("nothing", 500)).toEqual([]);
});

test("a reader that cannot be told is one all the same", () => {
  const camera = node(40, { "media.class": "Video/Source", "device.api": "libcamera" });
  const reader = node(50, { "client.id": 30 });
  const app = { "pipewire.access.portal.app_id": "org.gnome.Snapshot" };
  // No reader there, one of no program, and one whose process is not said.
  expect(cameraReaders([camera, link(60, 40, 50)], 500)).toEqual([null]);
  expect(cameraReaders([camera, node(50, {}), link(60, 40, 50)], 500)).toEqual([null]);
  expect(cameraReaders([camera, client(30, app), reader, link(60, 40, 50)], 500)).toEqual([null]);
});
