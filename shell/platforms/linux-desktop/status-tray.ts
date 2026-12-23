// The desktop's own tray icons for the computer: its network, its Bluetooth
// and its battery.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { followBattery, type Battery } from "../../../sdk/platform/native/linux/power.ts";
import { Menu } from "../../../sdk/gui/toolkit.ts";
import {
  followConnections,
  scanWifi,
  setWifi,
  type SystemNetworkState,
} from "../../../sdk/system/connections.ts";
import { joinWithPassword } from "../../../sdk/system/dialog/wifi-password.ts";
import { notify } from "../../../sdk/system/notify.ts";
import { openNearby, plainName, type NearbyThing } from "../../../sdk/system/nearby.ts";
import { add, onClick, remove, update } from "../../../sdk/system/tray.ts";
import { effect, untrack } from "../../../sdk/std/signal.ts";

const NETWORK = "system-network";
const BLUETOOTH = "system-bluetooth";
const BATTERY = "system-battery";
/** The levels a battery that is running out is told about, once each. */
const LOW = [10, 4] as const;
const WIFI_ROWS = 12;

export function networkLook(state: SystemNetworkState): { icon: string; label: string } {
  const active = state.wifi?.networks.find((each) => each.active);
  const cable = state.devices.find((each) => each.kind !== "wifi" && each.state === "connected");
  if (state.reach === "none") return { icon: "px-globe", label: "Not connected" };
  if (state.reach === "connecting") return { icon: "px-globe", label: "Connecting…" };
  const limited = state.reach === "limited" ? ", with no Internet" : "";
  if (cable || !active)
    return { icon: "px-globe", label: `Connected${cable ? " by cable" : ""}${limited}` };
  return {
    icon: "px-wifi",
    label: `${plainName(active.name)}, ${String(active.strength)}%${limited}`,
  };
}

export function batteryLook(battery: Battery): { icon: string; label: string } {
  const { level, charging, minutes } = battery;
  const time =
    minutes === null
      ? ""
      : `, ${String(Math.floor(minutes / 60))}:${String(minutes % 60).padStart(2, "0")} ${charging ? "until full" : "left"}`;
  return {
    icon:
      level > 70
        ? "px-battery-full"
        : level > 30
          ? "px-battery-medium"
          : level > 10
            ? "px-battery-low"
            : "px-battery",
    label: `Battery ${String(level)}%${charging ? ", plugged in" : ""}${time}`,
  };
}

/** Which of `LOW` a battery passed on its way from `before` to `now`. */
export function passedLow(before: Battery | null, now: Battery): number | null {
  if (now.charging) return null;
  const from = before && !before.charging ? before.level : 100;
  return [...LOW].reverse().find((level) => now.level <= level && from > level) ?? null;
}

function failed(error: unknown): void {
  notify(error instanceof Error ? error.message : String(error), { title: "Network" });
}

/** Where the tray's menus lead. */
export type NetworkWindows = Readonly<{
  /** The window that joins networks. */
  choose: () => void;
  /** The one with this computer's addresses. */
  settings: () => void;
}>;

/** Shows the network's icon until `ended` aborts. */
export function showNetwork(ended: AbortSignal, open: NetworkWindows): void {
  const state = followConnections(ended);
  let shown = false;
  const menuOf = (now: SystemNetworkState) => {
    const menu = new Menu();
    const { wifi } = now;
    if (wifi) {
      menu.add(
        new Menu("Wi-Fi")
          .indicator("check")
          .checked(wifi.on)
          .onClick(() => {
            setWifi(!wifi.on).catch(failed);
          }),
      );
      for (const network of wifi.networks.slice(0, WIFI_ROWS))
        menu.add(
          new Menu(plainName(network.name))
            .icon(network.secure ? "lock" : "wifi")
            .indicator("radio")
            .checked(network.active)
            .onClick(() => {
              if (!network.active) joinWithPassword(network, { signal: ended }).catch(failed);
            }),
        );
      menu.add(new Menu().separator()).add(new Menu("Chooser…").onClick(open.choose));
    }
    return menu.add(new Menu("Network Settings…").onClick(open.settings));
  };
  const stop = effect(() => {
    const now = state.get();
    if (!now) {
      if (shown) remove(NETWORK);
      shown = false;
      return;
    }
    const look = { ...networkLook(now), menu: menuOf(now) };
    if (shown) update(NETWORK, look);
    else add({ id: NETWORK, ...look });
    shown = true;
  });
  ended.addEventListener(
    "abort",
    () => {
      stop();
      remove(NETWORK);
    },
    { once: true },
  );
  scanWifi();
}

const isOn = (thing: NearbyThing) => thing.state === "connected" || thing.state === "joining";

export function bluetoothLabel(on: boolean, things: readonly NearbyThing[]): string {
  if (!on) return "Bluetooth is off";
  const connected = things.filter((each) => each.state === "connected");
  if (!connected.length) return "Bluetooth";
  return connected.map(deviceLabel).join(", ");
}

/** A device by its name, with what its battery has left. */
export function deviceLabel({ label, battery }: NearbyThing): string {
  return battery === null ? label : `${label}, ${String(battery)}%`;
}

/** Shows Bluetooth's icon, where the computer has it, until `ended` aborts:
 *  the devices it knows, to connect or let go, and the way to a new one. */
export function showBluetooth(ended: AbortSignal, choose: () => void): void {
  const nearby = openNearby(ended, { only: "bluetooth" });
  /** What was said of each device already. */
  const said = new Map<string, string>();
  let shown = false;
  const stop = effect(() => {
    const kinds = nearby.kinds.get().filter((each) => each.radio !== null);
    const [first] = kinds;
    if (!first?.radio) {
      if (shown) remove(BLUETOOTH);
      shown = false;
      return;
    }
    const { on } = first.radio;
    const known = kinds.flatMap((kind) =>
      kind.things
        .filter((each) => !each.wired && each.can.includes("forget"))
        .map((thing) => ({ kind: kind.id, thing })),
    );
    const menu = new Menu().add(
      new Menu("Bluetooth")
        .indicator("check")
        .checked(on)
        .onClick(() => {
          nearby.setRadio("sound", !on);
        }),
    );
    if (on && known.length) menu.add(new Menu().separator());
    for (const { kind, thing } of on ? known : [])
      menu.add(
        new Menu(deviceLabel(thing))
          .indicator("check")
          .checked(isOn(thing))
          .onClick(() => {
            if (thing.state === "joining") nearby.cancel(kind, thing.id);
            else if (thing.state === "connected") nearby.disconnect(kind, thing.id);
            else nearby.connect(kind, thing.id);
          }),
      );
    menu.add(new Menu().separator()).add(new Menu("Chooser…").onClick(choose));
    // The menu is closed by the time something fails.
    const tell = (key: string, why: string | null, title: string) => {
      if (why !== null && said.get(key) !== why)
        untrack(() => {
          notify(why, { title });
        });
      if (why === null) said.delete(key);
      else said.set(key, why);
    };
    tell("", first.why, "Bluetooth");
    for (const { thing } of known) tell(thing.id, thing.why, thing.label);
    const look = {
      icon: "px-bluetooth",
      label: bluetoothLabel(
        on,
        known.map((each) => each.thing),
      ),
      menu,
    };
    if (shown) update(BLUETOOTH, look);
    else add({ id: BLUETOOTH, ...look });
    shown = true;
  });
  ended.addEventListener(
    "abort",
    () => {
      stop();
      remove(BLUETOOTH);
    },
    { once: true },
  );
}

/** Shows the battery's icon, where there is one, until `ended` aborts. */
export function showBattery(system: DBusConnection, ended: AbortSignal): void {
  let last: Battery | null = null;
  const stop = followBattery(system, (battery) => {
    if (!battery) {
      if (last) remove(BATTERY);
      last = null;
      return;
    }
    const look = batteryLook(battery);
    if (last) update(BATTERY, { ...look, attention: !battery.charging && battery.level <= LOW[0] });
    else {
      add({ id: BATTERY, ...look });
      onClick(BATTERY, () => {
        if (last) notify(batteryLook(last).label);
      });
    }
    if (passedLow(last, battery) !== null)
      notify(`${String(battery.level)}% is left. Plug the computer in.`, {
        title: "The battery is low",
        timeout: 0,
      });
    last = battery;
  });
  ended.addEventListener(
    "abort",
    () => {
      stop();
      remove(BATTERY);
    },
    { once: true },
  );
}
