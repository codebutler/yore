// The Sharing tray icon: present while any sharing service is on (File
// Sharing, Web Site, Remote Shell, Remote Desktop), tinted the share colour
// while a neighbor is connected — a Remote Desktop or Remote Shell session,
// or a File Sharing / Web Site request in the last 30 seconds — and pulsed
// by each request. A live Remote Desktop session also holds it down
// (attention): the person at this desktop must always see that it is being
// watched. Its menu lists each service and who is using it, with Stop and
// Disconnect for live sessions. It is a pure subscriber: it reads each
// service's state and drives them only through their own commands.

import { Menu, foregroundColor, shareColor } from "../../sdk/gui/toolkit.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import { TOPIC_SERVICES_CHANGED } from "../../sdk/system/apps/internal/app-runtime-events.ts";
import { fileSharing, shellServing, webServing } from "../../sdk/system/sharing.ts";
import { remoteDesktopEnabled } from "../../sdk/system/remote-desktop.ts";
import {
  activeRemoteDesktopSession,
  revokeRemoteDesktopControl,
  stopRemoteDesktopSession,
} from "../../sdk/net/remote-desktop-host.ts";
import {
  TOPIC_SHELL_SESSIONS,
  kickSession,
  listSessions,
} from "../../sdk/system/shell-server/internal/sessions.ts";
import {
  RECENT_MS,
  TOPIC_SHARING_REQUEST,
  recentSharingClients,
  type RecentClient,
} from "../../sdk/system/sharing/internal/activity.ts";
import { dispatchUrl } from "../../sdk/system/urls.ts";
import { now } from "../../sdk/std/time.ts";
import {
  add,
  flashActivity,
  has,
  onClick,
  onContextMenu,
  remove,
  update,
} from "../../sdk/system/tray.ts";

const ID = "sharing";
const IDLE = foregroundColor(0.75);
const CONNECTED = shareColor(0.95);

let offs: (() => unknown)[] = [];
let expiry: ReturnType<typeof setTimeout> | null = null;

function short(key: string): string {
  return key.length > 16 ? `${key.slice(0, 12)}…` : key;
}

// Names are chosen by the peer, so one can pose as someone else: strip
// control and format characters (bidirectional overrides, zero-widths), and always pair the name
// with the identifier it cannot choose (its verified key, or the address).
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

function who(name: string, id: string): string {
  const clean = name.replace(UNSAFE, "").trim().slice(0, 40);
  return clean ? `${clean} (${short(id)})` : short(id);
}

function neighbor(client: RecentClient): string {
  return who(client.name, client.key || client.peer);
}

function openSettings(tab: string): void {
  void dispatchUrl(`settings-yorenet:${tab}`);
}

interface Snapshot {
  readonly files: boolean;
  readonly web: boolean;
  readonly shell: boolean;
  readonly remote: boolean;
  readonly desktop: ReturnType<typeof activeRemoteDesktopSession>;
  readonly shells: ReturnType<typeof listSessions>;
  readonly recent: RecentClient[];
}

function snapshot(): Snapshot {
  return {
    files: fileSharing.get(),
    web: webServing.get(),
    shell: shellServing.get(),
    remote: remoteDesktopEnabled.get(),
    desktop: activeRemoteDesktopSession(),
    shells: listSessions(),
    // A service switched off stops counting its recent neighbors at once.
    recent: recentSharingClients().filter((client) =>
      client.service === "files" ? fileSharing.get() : webServing.get(),
    ),
  };
}

function names(clients: RecentClient[]): string {
  return [...new Set(clients.map(neighbor))].join(", ");
}

function buildMenu(state: Snapshot): Menu {
  const items: Menu[] = [new Menu("Sharing").header()];
  const row = (label: string, tab: string) => new Menu(label).onClick(() => openSettings(tab));
  const files = state.recent.filter((client) => client.service === "files");
  const web = state.recent.filter((client) => client.service === "web");
  if (state.files)
    items.push(row(files.length ? `File Sharing — ${names(files)}` : "File Sharing", "sharing"));
  if (state.web) items.push(row(web.length ? `Web Site — ${names(web)}` : "Web Site", "web"));
  if (state.shell) {
    const count = state.shells.length;
    items.push(
      row(
        count ? `Remote Shell — ${count} session${count === 1 ? "" : "s"}` : "Remote Shell",
        "shell",
      ),
    );
    for (const session of state.shells)
      items.push(
        new Menu(`Disconnect ${who(session.name, session.peer)} · ${session.transport}`).onClick(
          () => kickSession(session.id),
        ),
      );
  }
  if (state.remote) {
    const desktop = state.desktop;
    items.push(
      row(
        desktop
          ? `Remote Desktop — ${desktop.control ? "controlled by" : "viewed by"} ${who(desktop.name, desktop.pubkey)}`
          : "Remote Desktop",
        "remote",
      ),
    );
    if (desktop?.control)
      items.push(new Menu("Revoke Control").onClick(revokeRemoteDesktopControl));
    if (desktop) items.push(new Menu("Stop Sharing Screen").onClick(stopRemoteDesktopSession));
  }
  items.push(new Menu().separator(), row("Sharing Settings…", "status"));
  return new Menu().replaceItems(items);
}

function openMenu(x: number, y: number): void {
  void import("../../sdk/gui/menu.ts").then(({ openContextMenu }) =>
    openContextMenu(x, y, buildMenu(snapshot()), desktopEnvironment()),
  );
}

function tooltip(state: Snapshot): string {
  const on = [
    state.files && "File Sharing",
    state.web && "Web Site",
    state.shell && "Remote Shell",
    state.remote && "Remote Desktop",
  ].filter(Boolean);
  const people = new Set<string>([
    ...state.recent.map(neighbor),
    ...state.shells.map((session) => who(session.name, session.peer)),
    ...(state.desktop ? [who(state.desktop.name, state.desktop.pubkey)] : []),
  ]);
  const connected = people.size ? ` — ${[...people].join(", ")} connected` : "";
  return `Sharing: ${on.join(", ")}${connected}`;
}

function refresh(): void {
  if (expiry) clearTimeout(expiry);
  expiry = null;
  const state = snapshot();
  if (!state.files && !state.web && !state.shell && !state.remote) {
    if (has(ID)) remove(ID);
    return;
  }
  const connected = !!state.desktop || state.shells.length > 0 || state.recent.length > 0;
  const look = {
    label: tooltip(state),
    color: connected ? CONNECTED : IDLE,
    attention: !!state.desktop,
  };
  if (has(ID)) update(ID, look);
  else {
    add({ id: ID, icon: "px-share", ...look });
    onClick(ID, (event) => openMenu(event.x, event.y));
    onContextMenu(ID, (event) => openMenu(event.x, event.y));
  }
  // A request stops counting RECENT_MS after it arrived: look again then.
  const oldest = state.recent.at(-1);
  if (oldest) expiry = setTimeout(refresh, Math.max(0, oldest.at + RECENT_MS - now()) + 50);
}

export function start(): Promise<void> {
  if (!offs.length)
    offs = [
      fileSharing.on(refresh),
      webServing.on(refresh),
      shellServing.on(refresh),
      remoteDesktopEnabled.on(refresh),
      busOn(TOPIC_SERVICES_CHANGED, refresh),
      busOn(TOPIC_SHELL_SESSIONS, refresh),
      busOn(TOPIC_SHARING_REQUEST, () => {
        refresh();
        if (has(ID)) flashActivity(ID);
      }),
    ];
  refresh();
  return Promise.resolve();
}

export function stop(): void {
  for (const off of offs) off();
  offs = [];
  if (expiry) clearTimeout(expiry);
  expiry = null;
  if (has(ID)) remove(ID);
}
