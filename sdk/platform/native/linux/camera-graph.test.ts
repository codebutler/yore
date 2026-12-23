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
    client(32, { "pipewire.sec.pid": 800 }),
    node(40, { "media.class": "Video/Source", "device.api": "v4l2" }),
    node(41, { "media.class": "Video/Source", "node.description": "A screen" }),
    node(50, { "media.class": "Stream/Input/Video", "client.id": 30 }),
    node(51, { "media.class": "Stream/Input/Video", "client.id": 31 }),
    node(52, { "media.class": "Stream/Input/Video", "client.id": 32 }),
    link(60, 40, 50),
    // A second one of the same program.
    link(61, 40, 50),
    link(62, 40, 51),
    link(63, 41, 52),
  ];
  expect(cameraReaders(dump)).toEqual([{ pid: 700 }, { app: "org.gnome.Snapshot" }]);
  expect(cameraReaders(dump.slice(0, 7))).toEqual([]);
  expect(cameraReaders("nothing")).toEqual([]);
});
