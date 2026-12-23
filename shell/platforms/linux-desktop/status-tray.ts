// The desktop's own tray icons for the computer: its network and its battery.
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
import { add, onClick, remove, update } from "../../../sdk/system/tray.ts";
import { effect } from "../../../sdk/std/signal.ts";

const NETWORK = "system-network";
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
  return { icon: "px-wifi", label: `${active.name}, ${String(active.strength)}%${limited}` };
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

/** Shows the network's icon until `ended` aborts. */
export function showNetwork(ended: AbortSignal, openPanel: () => void): void {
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
          new Menu(network.name)
            .icon(network.secure ? "lock" : "wifi")
            .indicator("radio")
            .checked(network.active)
            .onClick(() => {
              if (!network.active) joinWithPassword(network, { signal: ended }).catch(failed);
            }),
        );
      menu.add(new Menu().separator());
    }
    return menu.add(new Menu("Network Settings…").onClick(openPanel));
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

/** Shows the battery's icon, where there is one, until `ended` aborts;
 *  `heard` is told of each change. */
export function showBattery(
  system: DBusConnection,
  ended: AbortSignal,
  heard: (battery: Battery | null) => void,
): void {
  let last: Battery | null = null;
  const stop = followBattery(system, (battery) => {
    heard(battery);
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
