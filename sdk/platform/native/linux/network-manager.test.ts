import { expect, test } from "bun:test";
import { WifiPasswordError } from "../../system-network.ts";
import type { DBusConnection, DBusMatch } from "./dbus/connection.ts";
import { Variant, type DBusMessage, type DBusValue } from "./dbus/wire.ts";
import { openNetworkManager } from "./network-manager.ts";

const NM = "org.freedesktop.NetworkManager";
const RADIO = "/radio";
const HOME = new TextEncoder().encode("Home");
const CAFE = new TextEncoder().encode("Cafe");
type Groups = Map<string, Map<string, Variant>>;

/** NetworkManager with the network "Home" saved; `right` is its password. */
function networkManager(right: string | undefined, adds: boolean | "plain" = true) {
  const saved = new Map<string, Groups>([
    [
      "/saved/1",
      new Map([
        [
          "connection",
          new Map([
            ["id", new Variant("s", "Home")],
            ["uuid", new Variant("s", "the-old-one")],
            ["timestamp", new Variant("t", 5n)],
          ]),
        ],
        ["802-11-wireless", new Map([["ssid", new Variant("ay", HOME)]])],
        ["802-11-wireless-security", new Map([["key-mgmt", new Variant("s", "sae")]])],
        ["ipv4", new Map([["method", new Variant("s", "manual")]])],
      ]),
    ],
  ]);
  const down: (DBusValue | undefined)[] = [];
  const points: (DBusValue | undefined)[] = [];
  const listeners = new Set<{ match: DBusMatch; listener: (message: DBusMessage) => void }>();
  const says = (path: string, iface: string, ...body: number[]) => {
    for (const { match, listener } of listeners)
      if (match.member === "StateChanged" && match.interface === `${NM}.${iface}`)
        listener({ path, body } as unknown as DBusMessage);
  };
  /** The radio does one after the other: starting a second connection ends the
   *  one that is on its way. */
  let going = 0;
  let onItsWay: string | null = null;
  const start = (password: unknown) => {
    const active = `/active/${String(++going)}`;
    if (onItsWay) says(onItsWay, "Connection.Active", 4, 3);
    onItsWay = active;
    says(RADIO, "Device", 40, 30, 0);
    // One nobody answers for goes on until it is called off.
    if (password === "waits") return active;
    setTimeout(() => {
      onItsWay = null;
      if (password === right) {
        says(RADIO, "Device", 100, 90, 0);
        says(active, "Connection.Active", 2, 1);
      } else {
        says(active, "Connection.Active", 4, 3);
        says(RADIO, "Device", 120, 60, 7);
      }
    });
    return active;
  };
  const objects = () =>
    new Map<string, DBusValue>([
      [
        RADIO,
        new Map<string, DBusValue>([
          [`${NM}.Device`, new Map([["DeviceType", 2]])],
          [
            `${NM}.Device.Wireless`,
            new Map<string, DBusValue>([["AccessPoints", ["/twin", "/point", "/open"]]]),
          ],
        ]),
      ],
      // An open one that calls itself the same is heard first.
      ["/twin", new Map([[`${NM}.AccessPoint`, new Map([["Ssid", HOME]])]])],
      [
        "/point",
        new Map([
          [
            `${NM}.AccessPoint`,
            new Map<string, DBusValue>([
              ["Ssid", HOME],
              ["RsnFlags", 256],
            ]),
          ],
        ]),
      ],
      ["/open", new Map([[`${NM}.AccessPoint`, new Map([["Ssid", CAFE]])]])],
      ...[...saved.keys()].map((path): [string, DBusValue] => [
        path,
        new Map([[`${NM}.Settings.Connection`, new Map()]]),
      ]),
      ["/org/freedesktop/NetworkManager", new Map([[NM, new Map([["State", 70]])]])],
    ]);
  const bus = {
    subscribe(match: DBusMatch, listener: (message: DBusMessage) => void) {
      const each = { match, listener };
      listeners.add(each);
      return () => listeners.delete(each);
    },
    call({ path, member, body = [] }: { path: string; member: string; body?: DBusValue[] }) {
      if (member === "GetManagedObjects") return Promise.resolve([objects()]);
      if (member === "GetSettings") return Promise.resolve([saved.get(path)]);
      if (member === "Delete") saved.delete(path);
      if (member === "DeactivateConnection") down.push(body[0]);
      if (member === "AddAndActivateConnection") {
        if (!adds) return Promise.reject(new Error("not authorized"));
        const settings = body[0] as Groups;
        points.push(body[2]);
        if (adds === "plain" && settings.size > 1)
          return Promise.reject(new Error("ipv4.method: invalid"));
        saved.set("/saved/2", settings);
        const given = settings.get("802-11-wireless-security")?.get("psk")?.value;
        return Promise.resolve(["/saved/2", start(given)]);
      }
      if (member === "ActivateConnection") return Promise.resolve([start(right)]);
      return Promise.resolve([]);
    },
  } as unknown as DBusConnection;
  return { bus, saved, down, points, start };
}

async function opened(right: string | undefined, adds: boolean | "plain" = true) {
  const { bus, saved, down, points, start } = networkManager(right, adds);
  const network = openNetworkManager(bus);
  for (let i = 0; i < 200 && !network.read(); i++) await Bun.sleep(5);
  expect(network.read()?.wifi?.networks.find((each) => each.name === "Home")).toMatchObject({
    known: true,
    secure: true,
  });
  return { network, saved, down, points, start };
}

test("a password that is refused leaves the saved network as it was", async () => {
  const { network, saved } = await opened("right");
  const before = saved.get("/saved/1");
  // It fails while it is waited for.
  const tried = network.join("Home", { password: "wrong" }).catch((error: unknown) => error);
  expect(await tried).toBeInstanceOf(WifiPasswordError);
  expect([...saved]).toEqual([["/saved/1", before as Groups]]);
  network.dispose();
});

test("one that cannot be added leaves it too", async () => {
  const { network, saved } = await opened("right", false);
  expect(await network.join("Home", { password: "right" }).catch(String)).toContain(
    "not authorized",
  );
  expect([...saved.keys()]).toEqual(["/saved/1"]);
  network.dispose();
});

test("a password that is right takes the old one's place, with the user's settings", async () => {
  const { network, saved } = await opened("right");
  await network.join("Home", { password: "right" });
  expect([...saved.keys()]).toEqual(["/saved/2"]);
  const now = saved.get("/saved/2");
  expect(now?.get("ipv4")?.get("method")?.value).toBe("manual");
  expect([...(now?.get("connection")?.keys() ?? [])]).toEqual(["id"]);
  expect([...(now?.get("802-11-wireless-security")?.keys() ?? [])]).toEqual(["psk"]);
  network.dispose();
});

test("one the user does not want joined by itself is saved so", async () => {
  const { network, saved } = await opened("right");
  await network.join("Home", { password: "right", byItself: false });
  const about = saved.get("/saved/2")?.get("connection");
  expect([about?.get("id")?.value, about?.get("autoconnect")?.value]).toEqual(["Home", false]);
  network.dispose();
});

test("an open network is not joined again by itself, and an open twin not instead", async () => {
  const open = await opened(undefined);
  await open.network.join("Cafe");
  expect(open.saved.get("/saved/2")?.get("connection")?.get("autoconnect")?.value).toBe(false);
  open.network.dispose();
  const { network, points } = await opened("right");
  await network.join("Home", { password: "right" });
  expect(points).toEqual(["/point"]);
  network.dispose();
});

test("settings that are not taken back do not keep the user off the network", async () => {
  const { network, saved } = await opened("right", "plain");
  await network.join("Home", { password: "right" });
  expect([...saved.keys()]).toEqual(["/saved/2"]);
  expect([...(saved.get("/saved/2")?.keys() ?? [])]).toEqual(["802-11-wireless-security"]);
  network.dispose();
});

test("one that is called off is taken down, and the saved network stays", async () => {
  const { network, saved, down } = await opened("right");
  const calledOff = new AbortController();
  const tried = network
    .join("Home", { password: "waits", calledOff: calledOff.signal })
    .catch((error: unknown) => (error as Error).name);
  await Bun.sleep(5);
  calledOff.abort();
  expect(await tried).toBe("AbortError");
  expect(down).toEqual(["/active/1"]);
  expect([...saved.keys()]).toEqual(["/saved/1"]);
  expect(network.read()?.wifi?.remembered).toEqual(["Home"]);
  network.dispose();
});

test("another connection started meanwhile does not answer for this one", async () => {
  for (const other of ["right", "wrong"]) {
    const { network, saved, start } = await opened("right");
    const tried = network.join("Home", { password: "waits" }).catch(String);
    await Bun.sleep(5);
    // Another program's.
    start(other);
    expect(await tried).toBe("Error: It could not be connected to.");
    expect([...saved.keys()]).toEqual(["/saved/1"]);
    network.dispose();
  }
});
