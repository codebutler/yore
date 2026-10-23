/** Persistent, locally reachable indication of an attended screen share. */
import { Menu } from "../../sdk/gui/toolkit.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import { TOPIC_SERVICES_CHANGED } from "../../sdk/system/apps/internal/app-runtime-events.ts";
import {
  activeRemoteDesktopSession,
  revokeRemoteDesktopControl,
  stopRemoteDesktopSession,
} from "../../sdk/net/remote-desktop-host.ts";
import { add, has, onClick, onContextMenu, remove, update } from "../../sdk/system/tray.ts";

const ID = "remote-desktop-sharing";
let off: (() => void) | null = null;

function menu(x: number, y: number): void {
  const active = activeRemoteDesktopSession();
  openContextMenu(
    x,
    y,
    new Menu().replaceItems([
      ...(active?.control ? [new Menu("Revoke control").onClick(revokeRemoteDesktopControl)] : []),
      new Menu("Stop sharing").onClick(stopRemoteDesktopSession),
      new Menu("Remote Desktop Settings…").onClick(() => {
        void import("../../sdk/system/apps.ts").then(({ openApp }) => openApp("settings-yorenet"));
      }),
    ]),
    desktopEnvironment(),
  );
}

function refresh(): void {
  const active = activeRemoteDesktopSession();
  if (!active) {
    if (has(ID)) remove(ID);
    return;
  }
  const label = `${active.control ? "Remote control granted to" : "Sharing desktop with"} ${active.name} (${active.pubkey.slice(0, 12)}…)`;
  if (has(ID)) {
    update(ID, { label, attention: true });
    return;
  }
  add({ id: ID, icon: "px-monitor", label, attention: true });
  onClick(ID, (event) => menu(event.x, event.y));
  onContextMenu(ID, (event) => menu(event.x, event.y));
}

export function start(): Promise<void> {
  if (!off) off = busOn(TOPIC_SERVICES_CHANGED, refresh);
  refresh();
  return Promise.resolve();
}

export function stop(): void {
  off?.();
  off = null;
  if (has(ID)) remove(ID);
}
