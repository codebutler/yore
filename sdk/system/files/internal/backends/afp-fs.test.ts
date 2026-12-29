// End-to-end YoreFS AFP volume mount test: two real `aftertalk.wasm` stations
// (a Mac-like AFP server + a Yore client station), mounted into Yore's real
// VFS mount table via `mountAfpSession()` at `/Volumes/<Name>`, exercising
// list, stat, readBlob, write, mkdir, move/rename, remove, read-only mounts,
// and eject.

import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wasmHost } from "../../../../platform/wasm.ts";
import { AfpSession, UAM, discover } from "../../../appletalk/internal/afp.ts";
import {
  MacVolumeHost,
  serverStartPayload,
} from "../../../appletalk/internal/mac-volume.fixture.ts";
import { OP, type AtRecord } from "../../../appletalk/internal/records.ts";
import { createInbox, StationPump } from "../../../appletalk/internal/station.ts";
import { loadAfterTalk } from "../../../appletalk/internal/wasm.ts";
import {
  isEjectable,
  list,
  mkdir as vfsMkdir,
  move,
  readBlob,
  remove,
  stat,
  write,
} from "../../../files.ts";
import { ejectAllAfpMounts, ejectAfpMount, listAfpMounts, mountAfpSession } from "../afp-mount.ts";
import { bindFileSystem } from "../files-binding.ts";
import { createVfsInstance } from "../vfs-instance.ts";
import { createNativeSqliteUserFs } from "./native-sqlite-user-fs.ts";

interface Station {
  mac: Uint8Array;
  pump: StationPump;
}

const stations: Station[] = [];
const sameMac = (a: Uint8Array, b: Uint8Array) => a.every((x, i) => x === b[i]);

function route(from: Station, frame: Uint8Array): void {
  const dst = frame.subarray(0, 6);
  const multicast = ((dst[0] ?? 0) & 1) === 1;
  for (const to of stations) {
    if (to !== from && (multicast || sameMac(dst, to.mac))) {
      to.pump.receiveFrame(frame.slice());
    }
  }
}

async function createStation(
  mac: number[],
  onVolumeCall?: (call: AtRecord, s: Station) => void,
): Promise<Station> {
  const inbox = createInbox();
  const wasm = await loadAfterTalk(wasmHost(), {
    sendFrame: (f) => inbox.frames.push(f),
    event: (r) => inbox.events.push(r),
    volumeCall: (r) => inbox.volumeCalls.push(r),
    log: () => {},
  });
  let self: Station | null = null;
  const pump = new StationPump(wasm, inbox, {
    frame: (f) => {
      if (self) route(self, f);
    },
    volumeCall: (call) => {
      if (self) onVolumeCall?.(call, self);
    },
  });
  self = { mac: Uint8Array.from(mac), pump };
  self.pump.open(self.mac, 3);
  stations.push(self);
  return self;
}

let macHost: MacVolumeHost;
let macStation: Station;
let yoreStation: Station;
let serverEntity: { net: number; node: number; socket: number };

let root = "";
let releaseFs: () => void = () => {};

beforeAll(async () => {
  macHost = new MacVolumeHost([
    {
      id: 1,
      name: "Classic HD",
      files: {
        "ReadMe.txt": "Hello from Classic Mac!",
        "Docs/Guide.txt": "EtherTalk Phase 2",
      },
    },
    {
      id: 2,
      name: "Archive",
      files: {
        "License.txt": "Read-only archive",
      },
    },
  ]);

  macStation = await createStation([0x02, 0xaa, 0xbb, 0x00, 0x00, 0x01], (call, s) => {
    void macHost.handle(call).then((reply) => {
      s.pump.volumeReply(reply);
    });
  });
  yoreStation = await createStation([0x02, 0x79, 0x6f, 0x72, 0x65, 0x99]);

  const started = await macStation.pump.request(
    OP.serverStart,
    serverStartPayload({
      name: "Quadra 650",
      volumes: [
        { id: 1, name: "Classic HD" },
        { id: 2, name: "Archive", readOnly: true },
      ],
      guests: true,
      users: [],
    }),
  );
  expect(started.status).toBe(0);

  const found = await discover(yoreStation.pump, "AFPServer", 800);
  const quadra = found.find((e) => e.object === "Quadra 650");
  expect(quadra).toBeDefined();
  serverEntity = {
    net: quadra?.net ?? 0,
    node: quadra?.node ?? 0,
    socket: quadra?.socket ?? 250,
  };
}, 30_000);

afterAll(() => {
  for (const s of stations.splice(0)) s.pump.close("test done");
});

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "yore-afp-mount-")));
  const vfs = createVfsInstance({ userFs: createNativeSqliteUserFs({ rootDirectory: root }) });
  await vfs.init();
  releaseFs = bindFileSystem(vfs);
});

afterEach(async () => {
  await ejectAllAfpMounts();
  releaseFs();
  await rm(root, { recursive: true, force: true });
});

test("mounts a live AFP volume at /Volumes/<Name> with full read/write/mkdir/move/remove", async () => {
  const session = await AfpSession.connect(yoreStation.pump, serverEntity);
  await session.login(UAM.guest, "", new Uint8Array(0));
  const vol = await session.openVolume("Classic HD", null);

  const mounted = await mountAfpSession({
    session,
    volume: vol,
    server: "Quadra 650",
    address: `${String(serverEntity.net)}.${String(serverEntity.node)}`,
    transport: "appletalk",
    volumeName: "Classic HD",
    onDispose: () => session.disconnect(),
  });

  expect(mounted.path).toBe("/Volumes/Classic HD");
  expect(mounted.readOnly).toBe(false);
  expect(isEjectable(mounted.path)).toBe(true);
  expect(listAfpMounts()).toHaveLength(1);

  // /Volumes contains our mounted AFP volume.
  expect((await stat("/Volumes"))?.type).toBe("folder");
  expect((await list("/Volumes")).map((e) => e.name)).toContain("Classic HD");

  // list & stat & readBlob
  const top = await list(mounted.path);
  expect(top.map((e) => e.name).sort((a, b) => a.localeCompare(b))).toEqual(["Docs", "ReadMe.txt"]);
  expect(await (await readBlob(`${mounted.path}/ReadMe.txt`)).text()).toBe(
    "Hello from Classic Mac!",
  );
  expect(await (await readBlob(`${mounted.path}/Docs/Guide.txt`)).text()).toBe("EtherTalk Phase 2");

  // write new file
  await write(`${mounted.path}/Notes.txt`, { type: "note", body: "Written from Yore" });
  expect(await (await readBlob(`${mounted.path}/Notes.txt`)).text()).toBe("Written from Yore");

  // mkdir + write inside + rename/move + remove
  await vfsMkdir(`${mounted.path}/NewFolder`);
  expect((await stat(`${mounted.path}/NewFolder`))?.type).toBe("folder");
  await move(`${mounted.path}/Notes.txt`, `${mounted.path}/Renamed.txt`);
  expect(await stat(`${mounted.path}/Notes.txt`)).toBeNull();
  expect(await (await readBlob(`${mounted.path}/Renamed.txt`)).text()).toBe("Written from Yore");
  await remove(`${mounted.path}/Renamed.txt`);
  await remove(`${mounted.path}/NewFolder`);
  expect(await stat(`${mounted.path}/Renamed.txt`)).toBeNull();
  expect(await stat(`${mounted.path}/NewFolder`)).toBeNull();

  // eject cleanly unmounts and closes session
  expect(await ejectAfpMount(mounted.path)).toBe(true);
  expect(await stat(mounted.path)).toBeNull();
  expect(listAfpMounts()).toHaveLength(0);
  expect(session.closed).toBe(true);
}, 30_000);

test("read-only AFP volume enforces EROFS on mutations", async () => {
  const session = await AfpSession.connect(yoreStation.pump, serverEntity);
  await session.login(UAM.guest, "", new Uint8Array(0));
  const vol = await session.openVolume("Archive", null);

  const mounted = await mountAfpSession({
    session,
    volume: vol,
    server: "Quadra 650",
    address: `${String(serverEntity.net)}.${String(serverEntity.node)}`,
    transport: "appletalk",
    volumeName: "Archive",
    onDispose: () => session.disconnect(),
  });

  expect(mounted.readOnly).toBe(true);
  expect(await (await readBlob(`${mounted.path}/License.txt`)).text()).toBe("Read-only archive");

  const codeOf = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (err: unknown) => (err as { code?: string }).code ?? "ERR",
    );

  expect(await codeOf(write(`${mounted.path}/x.txt`, { type: "note", body: "nope" }))).toBe(
    "EROFS",
  );
  expect(await codeOf(vfsMkdir(`${mounted.path}/sub`))).toBe("EROFS");
  expect(await codeOf(remove(`${mounted.path}/License.txt`))).toBe("EROFS");

  expect(await ejectAfpMount(mounted.path)).toBe(true);
}, 30_000);
