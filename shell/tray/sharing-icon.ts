// The Sharing tray icon: present while any sharing service is on (File
// Sharing, Web Site, Remote Shell, Remote Desktop), tinted the share colour
// while a neighbor is connected — a Remote Desktop or Remote Shell session,
// or a File Sharing / Web Site request in the last 30 seconds — and pulsed
// by each request. A live Remote Desktop session also holds it down
// (attention): the person at this desktop must always see that it is being
// watched. Its menu checks the services that are on (choosing one turns it
// on or off) and says who is using each, with Stop and Disconnect for live
// sessions. It reads each service's state and drives them only through their
// own commands.

import { Menu, foregroundColor, shareColor } from "../../sdk/gui/toolkit.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import {
  fileSharing,
  setFileSharing,
  setShellServing,
  setWebServing,
  shellServing,
  webServing,
} from "../../sdk/system/sharing.ts";
import { remoteDesktopEnabled, setRemoteDesktopEnabled } from "../../sdk/system/remote-desktop.ts";
import type { ActiveRemoteDesktopSession } from "../../sdk/net/remote-desktop-host.ts";
import type { SessionInfo } from "../../sdk/system/shell-server/internal/types.ts";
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

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

const ID = "sharing";
const IDLE = foregroundColor(0.75);
const CONNECTED = shareColor(0.95);

/** Who has this computer's screen or a shell now, and the ways to end it. */
export interface LiveSessions {
  desktops(): readonly ActiveRemoteDesktopSession[];
  shells(): readonly SessionInfo[];
  /** Every one without a `sid`. */
  stopDesktop(sid?: string): void;
  revokeControl(): void;
  endShell(id: string): unknown;
  onChange(listener: () => void): () => void;
}

let expiry: ReturnType<typeof setTimeout> | null = null;

function short(key: string): string {
  return key.length > 16 ? `${key.slice(0, 12)}…` : key;
}

// Names are chosen by the peer, so one can pose as someone else: strip
// control and format characters (bidirectional overrides, zero-widths), and always pair the name
// with the identifier it cannot choose (its verified key, or the address). A peer
// without a verified key is said to be that: its peer id is its own choice too.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

function who(name: string, id: string): string {
  const clean = name.replace(UNSAFE, "").trim().slice(0, 40);
  return clean ? `${clean} (${short(id)})` : short(id);
}

export function neighbor(client: RecentClient): string {
  if (client.key) return who(client.name, client.key);
  return who("Unverified", client.peer.replace(UNSAFE, ""));
}

function openSettings(tab: string): void {
  void dispatchUrl(`settings-yorenet:${tab}`);
}

interface Snapshot {
  readonly files: boolean;
  readonly web: boolean;
  readonly shell: boolean;
  readonly remote: boolean;
  readonly desktops: ReturnType<LiveSessions["desktops"]>;
  readonly shells: ReturnType<LiveSessions["shells"]>;
  readonly recent: RecentClient[];
}

function snapshot(live: LiveSessions | undefined): Snapshot {
  return {
    files: fileSharing.get(),
    web: webServing.get(),
    shell: shellServing.get(),
    remote: remoteDesktopEnabled.get(),
    desktops: live?.desktops() ?? [],
    shells: live?.shells() ?? [],
    // A service switched off stops counting its recent neighbors at once.
    recent: recentSharingClients().filter((client) =>
      client.service === "files" ? fileSharing.get() : webServing.get(),
    ),
  };
}

function names(clients: RecentClient[]): string {
  return [...new Set(clients.map(neighbor))].join(", ");
}

// One checkable row per service, always all four: the check says whether
// it is on, and choosing the row turns it on or off. Who is using a service
// follows its row, with Disconnect and Stop for live sessions.
function buildMenu(state: Snapshot, live: LiveSessions | undefined): Menu {
  const items: Menu[] = [new Menu("Sharing").header()];
  const service = (label: string, on: boolean, set: (on: boolean) => unknown) =>
    new Menu(label)
      .indicator("check")
      .checked(on)
      .onClick(() => {
        void Promise.resolve(set(!on)).catch((error: unknown) =>
          console.warn(`[sharing-tray] ${label} toggle failed`, error),
        );
      });
  const detail = (text: string) => new Menu(text).enabled(false);
  const files = state.recent.filter((client) => client.service === "files");
  const web = state.recent.filter((client) => client.service === "web");

  items.push(service("File Sharing", state.files, setFileSharing));
  if (files.length) items.push(detail(`Browsing: ${names(files)}`));

  items.push(service("Web Site", state.web, setWebServing));
  if (web.length) items.push(detail(`Visiting: ${names(web)}`));

  items.push(service("Remote Shell", state.shell, setShellServing));
  for (const session of state.shells)
    items.push(
      new Menu(`Disconnect ${who(session.name, session.peer)} · ${session.transport}`).onClick(() =>
        live?.endShell(session.id),
      ),
    );

  items.push(service("Remote Desktop", state.remote, setRemoteDesktopEnabled));
  if (state.desktops.length > 0) {
    let anyControl = false;
    for (const desktop of state.desktops) {
      if (desktop.control) anyControl = true;
      const label = `${desktop.control ? "Controlled by" : "Viewed by"} ${who(desktop.name, desktop.pubkey)}`;
      if (state.desktops.length > 1) {
        items.push(
          new Menu(`Disconnect ${label}`).onClick(() => {
            live?.stopDesktop(desktop.sid);
          }),
        );
      } else {
        items.push(detail(label));
      }
    }
    if (anyControl)
      items.push(
        new Menu("Revoke Control").onClick(() => {
          live?.revokeControl();
        }),
      );
    items.push(
      new Menu(
        state.desktops.length > 1 ? "Stop Sharing Screen (All)" : "Stop Sharing Screen",
      ).onClick(() => {
        live?.stopDesktop();
      }),
    );
  }

  items.push(
    new Menu().separator(),
    new Menu("Sharing Settings…").onClick(() => {
      openSettings("status");
    }),
  );
  return new Menu().replaceItems(items);
}

function openMenu(x: number, y: number, live: LiveSessions | undefined): void {
  void import("../../sdk/gui/menu.ts").then(({ openContextMenu }) =>
    openContextMenu(x, y, buildMenu(snapshot(live), live), desktopEnvironment()),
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
    ...state.desktops.map((desktop) => who(desktop.name, desktop.pubkey)),
  ]);
  const connected = people.size ? ` — ${[...people].join(", ")} connected` : "";
  return `Sharing: ${on.join(", ")}${connected}`;
}

function refresh(live: LiveSessions | undefined): void {
  if (expiry) clearTimeout(expiry);
  expiry = null;
  const state = snapshot(live);
  if (!state.files && !state.web && !state.shell && !state.remote) {
    if (has(ID)) remove(ID);
    return;
  }
  const connected = state.desktops.length > 0 || state.shells.length > 0 || state.recent.length > 0;
  const look = {
    label: tooltip(state),
    color: connected ? CONNECTED : IDLE,
    attention: state.desktops.length > 0,
  };
  if (has(ID)) update(ID, look);
  else {
    add({ id: ID, icon: "px-share", ...look });
    onClick(ID, (event) => {
      openMenu(event.x, event.y, live);
    });
    onContextMenu(ID, (event) => {
      openMenu(event.x, event.y, live);
    });
  }
  // A request stops counting RECENT_MS after it arrived: look again then.
  const oldest = state.recent.at(-1);
  if (oldest)
    expiry = setTimeout(
      () => {
        refresh(live);
      },
      Math.max(0, oldest.at + RECENT_MS - now()) + 50,
    );
}

/** Shows the icon while anything is shared, until released. Without `live`,
 *  who sees the screen or has a shell is shown elsewhere. */
export function showSharingIcon(live?: LiveSessions): () => void {
  const again = () => {
    refresh(live);
  };
  const offs = [
    fileSharing.on(again),
    webServing.on(again),
    shellServing.on(again),
    remoteDesktopEnabled.on(again),
    live?.onChange(again),
    busOn(TOPIC_SHARING_REQUEST, () => {
      again();
      if (has(ID)) flashActivity(ID);
    }),
  ];
  again();
  return () => {
    for (const off of offs) off?.();
    if (expiry) clearTimeout(expiry);
    expiry = null;
    if (has(ID)) remove(ID);
  };
}
