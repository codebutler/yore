import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Properties } from "./dbus/objects.ts";
import { Variant } from "./dbus/wire.ts";
import { createIconTheme } from "./icon-theme.ts";
import { readVolumes } from "./drives.ts";
import { isInternetAddress } from "../internet-address.ts";
import { readNetwork } from "./network-manager.ts";
import { readBattery } from "./power.ts";
import { parseMemory, parseStat } from "./processes.ts";
import { openLinuxSound, parseVolume } from "./sound.ts";

test("a process's name may hold spaces and parentheses", () => {
  const line = `42 (tmux: (server) x) S 1 42 42 0 -1 4194304 900 0 0 0 250 50 0 0 20 0 1 0 77 1 2 3`;
  expect(parseStat(line)).toEqual({ name: "tmux: (server) x", seconds: 3 });
  expect(parseStat("")).toBeNull();
});

test("memory is what is resident, and none for a part of the kernel", () => {
  expect(parseMemory("Name:\tcalc\nVmRSS:\t   2048 kB\n")).toBe(2 * 1024 * 1024);
  expect(parseMemory("Name:\tkthreadd\n")).toBe(0);
});

test("the volume is read as wpctl says it", () => {
  expect(parseVolume("Volume: 0.40\n")).toEqual({ volume: 0.4, muted: false });
  expect(parseVolume("Volume: 1.30 [MUTED]\n")).toEqual({ volume: 1, muted: true });
  expect(parseVolume("")).toBeNull();
});

test("the volume is asked for until there is one, and a late answer is not silence", async () => {
  const answers = ["", null, "Volume: 0.40\n", null, "Volume: 0.60\n"];
  let asked = 0;
  const heard: unknown[] = [];
  const volume = openLinuxSound({
    follow: false,
    retryMs: 1,
    run: () => Promise.resolve(answers[asked++] ?? null),
  });
  volume.subscribe(() => heard.push(volume.read()));
  expect(volume.read()).toBeNull();
  await Bun.sleep(40);
  expect(heard).toEqual([{ volume: 0.4, muted: false }]);
  expect(asked).toBe(3);
  volume.dispose();
});

test("a computer without sound is not asked for ever", async () => {
  let asked = 0;
  const volume = openLinuxSound({
    follow: false,
    retryMs: 0,
    run: () => Promise.resolve(String(asked++)),
  });
  volume.read();
  await Bun.sleep(60);
  expect(asked).toBe(9);
  volume.dispose();
});

test("a battery is read as UPower tells it", () => {
  const device = { IsPresent: true, State: 2, Percentage: 41.6, TimeToEmpty: 5400n };
  expect(readBattery(device)).toEqual({ level: 42, charging: false, minutes: 90 });
  expect(readBattery({ ...device, State: 4, TimeToFull: 0n })).toEqual({
    level: 42,
    charging: true,
    minutes: null,
  });
  expect(readBattery({ IsPresent: false })).toBeNull();
});

const NM = "org.freedesktop.NetworkManager";
const root = "/org/freedesktop/NetworkManager";
const bytes = (value: string) => new TextEncoder().encode(value);

test("the network is read from NetworkManager's objects", () => {
  const point = (name: string, strength: number, rsn: number) => ({
    [`${NM}.AccessPoint`]: { Ssid: bytes(name), Strength: strength, RsnFlags: rsn, Flags: 0 },
  });
  const objects = new Map<string, Record<string, Properties>>([
    [root, { [NM]: { State: 70, WirelessEnabled: true } }],
    ["/lo", { [`${NM}.Device`]: { Interface: "lo", DeviceType: 32, State: 100 } }],
    [
      "/eth",
      {
        [`${NM}.Device`]: {
          Interface: "enp1s0",
          DeviceType: 1,
          State: 100,
          ActiveConnection: "/active",
          Ip4Config: "/ip",
          HwAddress: "52:54:00:12:34:56",
        },
      },
    ],
    ["/active", { [`${NM}.Connection.Active`]: { Id: "Wired" } }],
    [
      "/ip",
      {
        [`${NM}.IP4Config`]: {
          Gateway: "10.0.2.2",
          AddressData: [
            new Map([
              ["address", new Variant("s", "10.0.2.15")],
              ["prefix", new Variant("u", 24)],
            ]),
          ],
          NameserverData: [new Map([["address", new Variant("s", "10.0.2.3")]])],
        },
      },
    ],
    [
      "/wifi",
      {
        [`${NM}.Device`]: { Interface: "wlan0", DeviceType: 2, State: 30 },
        [`${NM}.Device.Wireless`]: {
          AccessPoints: ["/a", "/b", "/c", "/d"],
          ActiveAccessPoint: "/",
        },
      },
    ],
    ["/a", point("Home", 40, 0x188)],
    ["/b", point("Home", 71, 0x188)],
    ["/c", point("Café", 80, 0)],
    ["/d", point("", 99, 0)],
  ]);
  // Its own hotspot is no network it has joined.
  objects.set("/hotspot", {
    [`${NM}.Device`]: { Interface: "wlan1", DeviceType: 2, State: 100 },
    [`${NM}.Device.Wireless`]: { Mode: 3, AccessPoints: ["/own"], ActiveAccessPoint: "/own" },
  });
  objects.set("/own", point("Mine", 0, 1));
  objects.set("/p2p", {
    [`${NM}.Device`]: { Interface: "p2p-dev-wlan0", DeviceType: 30, State: 30 },
  });
  const state = readNetwork(objects, [{ path: "/s/1", wifi: "Home" }]);
  expect(state?.reach).toBe("full");
  expect(state?.devices).toEqual([
    {
      name: "enp1s0",
      kind: "ethernet",
      state: "connected",
      connection: "Wired",
      addresses: ["10.0.2.15/24"],
      gateway: "10.0.2.2",
      dns: ["10.0.2.3"],
      hardware: "52:54:00:12:34:56",
    },
    expect.objectContaining({ name: "wlan0", kind: "wifi", state: "disconnected" }),
    expect.objectContaining({ name: "wlan1", kind: "wifi", state: "connected" }),
  ]);
  expect(state?.wifi).toEqual({
    on: true,
    networks: [
      { name: "Café", strength: 80, secure: false, active: false, known: false },
      { name: "Home", strength: 71, secure: true, active: false, known: true },
    ],
    remembered: ["Home"],
  });
  expect(readNetwork(new Map(), [])).toBeNull();
});

test("an icon is found in the user's theme, those it builds on, then anywhere", () => {
  const home = mkdtempSync(join(tmpdir(), "yore-icons-"));
  try {
    const put = (path: string, source = "x") => {
      mkdirSync(dirname(join(home, path)), { recursive: true });
      writeFileSync(join(home, path), source);
    };
    put(
      "share/icons/Mine/index.theme",
      "[Icon Theme]\nInherits=Base\nDirectories=16/apps\n[16/apps]\nSize=16\nType=Fixed\n",
    );
    put(
      "share/icons/Base/index.theme",
      "[Icon Theme]\nDirectories=48/apps,scalable/apps\n[48/apps]\nSize=48\n[scalable/apps]\nSize=64\nMinSize=8\nMaxSize=512\nType=Scalable\n",
    );
    put("share/icons/Mine/16/apps/mail.png");
    put("share/icons/Base/48/apps/mail.png");
    put("share/icons/Base/48/apps/web.png");
    put("share/icons/Base/scalable/apps/web.svg");
    put("share/pixmaps/old.png");
    put("own/tray.png");
    const icons = createIconTheme({ dataFolders: [join(home, "share")], home, theme: "Mine" });
    const found = (name: string, size: number, folder?: string) =>
      icons.find(name, size, folder)?.slice(home.length + 1) ?? null;
    expect(found("mail", 32)).toBe("share/icons/Mine/16/apps/mail.png");
    expect(found("web", 32)).toBe("share/icons/Base/scalable/apps/web.svg");
    expect(found("old", 32)).toBe("share/pixmaps/old.png");
    expect(found("tray", 32, join(home, "own"))).toBe("own/tray.png");
    expect(found("nothing", 32)).toBeNull();
    expect(icons.find(join(home, "own/tray.png"), 32)).toBe(join(home, "own/tray.png"));
    // What another program names may be no picture at all.
    expect(Bun.spawnSync(["mkfifo", join(home, "own/pipe.png")]).exitCode).toBe(0);
    put("own/huge.png", "x".repeat(5 * 1024 * 1024));
    for (const name of ["pipe", "huge"]) expect(found(name, 32, join(home, "own"))).toBeNull();
    expect(icons.find("/dev/zero", 32)).toBeNull();
    expect(icons.find(join(home, "own"), 32)).toBeNull();
    expect(found("../../own/tray", 32)).toBeNull();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the drives that come and go are read, and the system's own are not", () => {
  const UD = "org.freedesktop.UDisks2";
  const zero = (value: string) => bytes(`${value}\0`);
  const block = (device: string, label: string, more: Properties, folder = "") => ({
    [`${UD}.Block`]: {
      Device: zero(device),
      IdLabel: label,
      Drive: "/",
      HintSystem: false,
      HintIgnore: false,
      ReadOnly: false,
      ...more,
    },
    [`${UD}.Filesystem`]: { MountPoints: folder ? [zero(folder)] : [] },
  });
  const objects = new Map<string, Record<string, Properties>>([
    ["/vda2", block("/dev/vda2", "root", { HintSystem: true, Drive: "/disk" }, "/")],
    ["/sdb1", block("/dev/sdb1", "HOLIDAY", { Drive: "/stick" }, "/run/media/me/HOLIDAY")],
    ["/sdc1", block("/dev/sdc1", "", { Drive: "/other" })],
    // A disc image of the user's, whose files are in a partition of it.
    [
      "/loop0",
      {
        [`${UD}.Block`]: { Device: zero("/dev/loop0"), HintSystem: true },
        [`${UD}.Loop`]: { SetupByUID: 1000 },
      },
    ],
    [
      "/loop0p1",
      {
        ...block("/dev/loop0p1", "DISC", { HintSystem: true, ReadOnly: true }),
        [`${UD}.Partition`]: { Table: "/loop0" },
      },
    ],
    // The system's own image.
    ["/loop1", { ...block("/dev/loop1", "snap", {}), [`${UD}.Loop`]: { SetupByUID: 0 } }],
  ]);
  const volume = { readOnly: false, folders: [] };
  expect(readVolumes(objects, 1000)).toEqual([
    {
      ...volume,
      object: "/sdb1",
      holder: "/stick",
      device: "/dev/sdb1",
      label: "HOLIDAY",
      folders: ["/run/media/me/HOLIDAY"],
    },
    { ...volume, object: "/sdc1", holder: "/other", device: "/dev/sdc1", label: "sdc1" },
    {
      ...volume,
      object: "/loop0p1",
      holder: "/loop0",
      device: "/dev/loop0p1",
      label: "DISC",
      readOnly: true,
    },
  ]);
});

test("only an address out on the Internet is one", () => {
  const out = ["1.1.1.1", "93.184.216.34", "2606:4700::1111", "::ffff:8.8.8.8", "64:ff9b::808:808"];
  const near = [
    "127.0.0.1",
    "127.9.9.9",
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "224.0.0.251",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
    "fe80::1%eth0",
    "fd00::1",
    "ff02::1",
    "localhost",
  ];
  expect(out.filter((each) => !isInternetAddress(each))).toEqual([]);
  expect(near.filter(isInternetAddress)).toEqual([]);
});
