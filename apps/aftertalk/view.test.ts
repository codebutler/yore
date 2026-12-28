import { expect, test } from "bun:test";
import { recordingWindowEnvironment } from "../../sdk/gui/test-environment.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import type { AfterTalkOps } from "./store.ts";
import { buildAfterTalkView } from "./view.ts";

function stubOps(): AfterTalkOps {
  return {
    acquireStation: () => Promise.resolve({ release: () => {} }),
    discover: () =>
      Promise.resolve([
        {
          object: "Quadra 650",
          type: "AFPServer",
          zone: "*",
          net: 65280,
          node: 42,
          socket: 250,
          address: "65280.42",
          isSelf: false,
        },
      ]),
    probe: () =>
      Promise.resolve({
        target: "65280.42:250",
        transport: "appletalk",
        address: "65280.42",
        serverName: "Quadra 650",
        machineType: "Macintosh",
        afpVersions: ["AFPVersion 2.1"],
        uams: ["No User Authent"],
      }),
    listVolumes: () => Promise.resolve([{ name: "Macintosh HD", hasPassword: false }]),
    browseDir: () => Promise.resolve([]),
    readFile: () => Promise.resolve(new Uint8Array(0)),
    writeFile: () => Promise.resolve(),
    mkdir: () => Promise.resolve(),
    remove: () => Promise.resolve(),
    mount: (opts) =>
      Promise.resolve({
        path: `/Volumes/${opts.volume}`,
        server: "Quadra 650",
        address: "65280.42",
        transport: "appletalk",
        volume: opts.volume,
        readOnly: false,
        user: null,
        mountedAt: 0,
      }),
    unmount: () => Promise.resolve(true),
    readVfsBytes: () => Promise.resolve(new Uint8Array(0)),
    writeVfsBytes: () => Promise.resolve(),
    openInFiler: () => Promise.resolve(),
    getStatus: () => ({
      state: "serving",
      serverName: "Yore",
      address: "65280.129",
      volumes: ["Shared"],
      reason: null,
      macs: [],
    }),
    onStatus: () => () => {},
    getMounts: () => [],
    onMounts: () => () => {},
    getFileSharing: () => true,
    onFileSharing: () => () => {},
    setFileSharing: () => Promise.resolve(true),
    getSharedFolders: () => ["/Shared"],
    onSharedFolders: () => () => {},
    shareFolder: () => Promise.resolve("added"),
    unshareFolder: () => Promise.resolve(),
    isLanEnabled: () => true,
    enableLan: () => Promise.resolve(),
  };
}

test("AfterTalk view mounts cleanly under the recording renderer and registers commands", async () => {
  const { environment } = recordingWindowEnvironment();
  const win = new Window({ frame: { name: "AfterTalk", noTitlebar: true, noResize: true } });
  const mounted = environment.mount(win);
  const view = buildAfterTalkView(win, stubOps());
  await view.activate();
  mounted.flush();

  const ids = win.commands().map((c) => c.id);
  expect(ids).toContain("aftertalk.refresh");
  expect(ids).toContain("aftertalk.connect");
  expect(ids).toContain("aftertalk.mount");
  expect(ids).toContain("aftertalk.open-filer");
  expect(ids).toContain("aftertalk.sharing");

  view.dispose();
  mounted.dispose();
});
