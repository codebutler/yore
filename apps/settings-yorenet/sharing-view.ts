// Settings → YoreNet — File Sharing + Remote Shell tabs (folded in from the
// retired Sharing app). Each tab is a service-header band (icon tile, name,
// one-line description, LED, labeled "Enabled" checkbox) over the service's
// own content, which dims (opacity + no pointer events) while the service is
// off. Writes flow through sdk/system/neighbors/identity.ts (sharing) and
// sdk/system/shell-server/config.ts (remote shell); a folder add/remove re-
// broadcasts hello + invalidates /Neighbors exactly like the retired app.
// Model ops live in sdk/system/sharing.ts; this file is widgets + signals only.

import { errorText } from "../../sdk/std/errors.ts";
import { signal, computed, type ReadSignal } from "../../sdk/std/signal.ts";
import {
  Box,
  Button,
  Checkbox,
  Icon,
  EmptyState,
  Select,
  each,
  accentColor as accent,
  foregroundColor as fg,
  successColor as success,
  transparentColor as transparent,
  Style,
  Text,
  Badge,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import { folderSharing } from "../../sdk/system/folder-sharing.ts";
import { networkFolders } from "./network-folders.ts";
import { canOffer } from "../../sdk/system/yorenet-connection.ts";
import { onCleanup } from "../../sdk/gui/view.ts";
import {
  getSharingEnabled,
  getSharingEnabledSync,
  setSharingEnabled,
  sharingEnabledProp,
  getSharedPaths,
  hostnameProp,
  silentPathsProp,
} from "../../sdk/system/neighbors/identity.ts";
import {
  shellPeers,
  forgetShellPeer,
  getServingEnabledSync as getShellServingSync,
  setServingEnabled as setShellServing,
  servingEnabledProp as shellServingEnabledProp,
} from "../../sdk/system/shell-server/config.ts";
import {
  shareFolder as addSharedFolder,
  unshareFolder as removeSharedFolder,
} from "../../sdk/system/sharing.ts";
import { openFolderDialog } from "../../sdk/system/dialog.ts";
import {
  appleTalkStatus,
  confirmMacWritesStop,
  type AppleTalkStatus,
} from "../../sdk/system/appletalk.ts";
import { smbStatus, confirmSmbWritesStop, type SmbStatus } from "../../sdk/system/smb.ts";
import {
  remoteDesktopEnabled,
  setRemoteDesktopEnabled,
  remoteDesktopClipboardSync,
  setRemoteDesktopClipboardSync,
  remoteDesktopMaxViewers,
  setRemoteDesktopMaxViewers,
  remoteDesktopAllowResize,
  setRemoteDesktopAllowResize,
  remoteDesktopAudioEnabled,
  setRemoteDesktopAudioEnabled,
  remoteDesktopAllowPointerLock,
  setRemoteDesktopAllowPointerLock,
  remoteDesktopAvailability,
  onRemoteDesktopAvailabilityChanged,
  remoteDesktopPeers,
  forgetRemoteDesktopPeer,
  type ClipboardSyncMode,
  type PeerPolicyState,
  type RemoteDesktopAvailability,
} from "../../sdk/system/remote-desktop.ts";
import {
  activeRemoteDesktopSessions,
  createRemoteDesktopInvite,
  stopRemoteDesktopSession,
} from "../../sdk/net/remote-desktop-host.ts";
import { copyText } from "../../sdk/system/clipboard.ts";
import { folder } from "../../sdk/system/files.ts";
import { timeText } from "../../sdk/system/time-format.ts";

// One row of a removable list (a shared folder, a blocked requester): its
// glyph, its label, and a ghost × that removes it.
function removableRow(
  icon: string,
  label: string,
  tooltip: string,
  onRemove: () => void,
  beside?: Widget,
): Box {
  const row = new Box()
    .flexRow()
    .gap(8)
    .padY(4)
    .padL(14)
    .padR(10)
    .hover(new Style().background(accent(0.08)))
    .child(new Icon(icon).w(16).h(16).foreground(accent(0.8)).flexNone())
    .child(new Text().style("inline").grow().foreground(fg(0.95)).ellipsis().text(label));
  if (beside) row.child(beside);
  return row.child(
    new Button()
      .look("ghost")
      .size(16)
      .lineHeight(1)
      .rounded(0)
      .padY(0)
      .padX(5)
      .foreground(fg(0.6))
      .hover(new Style().foreground(accent(1)).border(accent(0.5)).background(accent(0.1)))
      .tooltip(tooltip)
      .onClick(onRemove)
      .child(new Icon("cancel")),
  );
}

const REMOTE_DESKTOP_GRANTS: Readonly<Record<string, string>> = {
  view: "view",
  control: "control",
};

interface PeerRow {
  readonly key: string;
  readonly pubkey: string;
  readonly label: string;
}

// The Trusted and Blocked lists of one YoreNet service: who is let in, or
// refused, without being asked. Removing a row forgets the choice, so that
// requester is asked again. `grants` names what a trust covers, when a
// service has more than one grant (Remote Desktop's view and control).
function peerLists(
  peers: { get(): PeerPolicyState; on(fn: () => void): () => boolean },
  forget: (pubkey: string) => boolean,
  grants: Readonly<Record<string, string>>,
): Box {
  const state = signal(peers.get());
  onCleanup(
    peers.on(() => {
      state.set(peers.get());
    }),
  );
  const who = (peer: { name: string; pubkey: string }) =>
    `${peer.name || "Unnamed"} · ${peer.pubkey.slice(0, 12)}…`;
  const list = (
    heading: string,
    rows: ReadSignal<readonly PeerRow[]>,
    empty: string,
    icon: string,
    tooltip: string,
  ) => {
    const none: PeerRow = { key: "", pubkey: "", label: "" };
    return new Box()
      .flexCol()
      .gap(2)
      .child(new Text(heading).style("section").padX(14).padT(8).padB(4))
      .child(
        each(
          computed(() => (rows.get().length ? rows.get() : [none])),
          (row) =>
            row === none
              ? new EmptyState(empty).padY(6)
              : removableRow(icon, row.label, tooltip, () => void forget(row.pubkey)),
        )
          .flexCol()
          .maxH(160)
          .scrollY(),
      );
  };
  // Rows are keyed by what they show, so an unchanged row keeps its widget.
  const rowCache = new Map<string, PeerRow>();
  const row = (pubkey: string, label: string): PeerRow => {
    const key = `${pubkey}|${label}`;
    let found = rowCache.get(key);
    if (!found) rowCache.set(key, (found = { key, pubkey, label }));
    return found;
  };
  const trusted = computed(() =>
    state.get().trusted.map((peer) => {
      const named = peer.grants.map((grant) => grants[grant]).filter(Boolean);
      return row(peer.pubkey, who(peer) + (named.length ? ` · ${named.join(", ")}` : ""));
    }),
  );
  const blocked = computed(() => state.get().blocked.map((peer) => row(peer.pubkey, who(peer))));
  return new Box()
    .flexCol()
    .minH(0)
    .child(list("Trusted", trusted, "Nobody is trusted.", "user-plus", "Stop trusting"))
    .child(list("Blocked", blocked, "Nobody is blocked.", "user-x", "Unblock"));
}

function remoteStatusText(enabled: boolean, availability: RemoteDesktopAvailability): string {
  if (!enabled) return "Sharing is off. Enable it to allow requests from YoreNet neighbors.";
  switch (availability) {
    case "ready":
      return "Each request asks for your approval, unless you trusted or blocked the requester below.";
    case "offline":
      return "YoreNet is offline. Sharing resumes when it reconnects.";
    case "hidden":
      return "Sharing is paused while this desktop is hidden. A new request needs approval when you return.";
    case "screensaver":
      return "Sharing is paused while the screensaver is active.";
    case "viewing-remote":
      return "Sharing is paused while you view another desktop.";
    case "capture-unavailable":
      return "This renderer cannot capture the desktop. DOM hosting requires html-in-canvas; Skia needs an active canvas.";
    case "desktop-unavailable":
      return "The desktop cannot be shown now: it is locked, or does not answer. Sharing resumes when it can.";
  }
}

export interface SharingTabsHandle {
  fileSharingWidget: Box;
  remoteShellWidget: Box;
  remoteDesktopWidget: Box;
  sharingOn: ReadSignal<boolean>;
  shellOn: ReadSignal<boolean>;
  remoteOn: ReadSignal<boolean>;
  /** Register the ONE listener for transient status messages (Saved. /
   *  Added … / Removed …) — view.ts surfaces them in the shared StatusBar. */
  onNotice(fn: (text: string) => void): void;
  refresh(): Promise<void>;
}

// A square accent-tinted icon badge — the visual anchor of each service
// header band (mirrors settings-sharing's `iconTile()` recipe).
function iconTile(name: string, size: number, iconSize: number): Box {
  return new Box()
    .flexNone()
    .flexRow()
    .justify("center")
    .items("center")
    .w(size)
    .h(size)
    .background(accent(0.1))
    .border(accent(0.35))
    .child(new Icon(name).w(iconSize).h(iconSize).foreground(accent(0.9)));
}

// An LED that lights green (with a soft glow) when its signal is on and
// rests as a hollow dim ring when off.
function led(on: ReadSignal<boolean>): Badge {
  return new Badge()
    .dot(8)
    .bindLight(computed(() => (on.get() ? success(0.9) : transparent())))
    .bindShadows(
      computed(() =>
        on.get()
          ? [
              { offsetX: 0, offsetY: 0, blur: 6, spread: 0, color: success(0.6) },
              { offsetX: 0, offsetY: 0, blur: 0, spread: 1, color: success(0.5) },
            ]
          : [{ offsetX: 0, offsetY: 0, blur: 0, spread: 1, color: fg(0.3), inset: true }],
      ),
    );
}

/** The AppleTalk file server's line under the shared folders. */
export function appleTalkLine(status: AppleTalkStatus): string {
  const name = status.serverName ? `“${status.serverName}”` : "this computer";
  switch (status.state) {
    case "serving": {
      const n = status.volumes.length;
      const macs = status.macs.length;
      const to = macs ? ` to ${String(macs)} ${macs === 1 ? "Mac" : "Macs"}` : "";
      return `Also visible to Macs on the Yore LAN as ${name} — serving ${String(n)} ${n === 1 ? "volume" : "volumes"}${to}.`;
    }
    case "starting":
      return `Also visible to Macs on the Yore LAN as ${name} — starting…`;
    case "error":
      return `Macs on the Yore LAN: error — ${status.reason ?? "the server stopped"}`;
    case "unavailable":
      return `Macs on the Yore LAN: unavailable — ${status.reason ?? "no AppleTalk here"}`;
    case "off":
      return status.reason
        ? `Macs on the Yore LAN: off — ${status.reason}`
        : "Macs on the Yore LAN: off — starts when a virtual machine joins the Yore LAN.";
  }
}

/** The line under it while Macs are connected: each one's AppleTalk
 *  address and when it connected (a Mac sends no name of its own); "" when
 *  none is. */
export function appleTalkMacsLine(status: AppleTalkStatus, timeOf: (ms: number) => string): string {
  if (status.state !== "serving" || !status.macs.length) return "";
  return `Connected: ${status.macs.map((m) => `${m.address} (since ${timeOf(m.since)})`).join(", ")}`;
}

/** The SMB file server's status line under the shared folders. */
export function smbLine(status: SmbStatus): string {
  const name = status.serverName ? `\\\\${status.serverName}` : "this computer";
  switch (status.state) {
    case "serving": {
      const n = status.shares.length;
      const c = status.clients.length;
      const to = c ? ` to ${String(c)} ${c === 1 ? "client" : "clients"}` : "";
      const addr = status.address ? ` (${status.address})` : "";
      return `Also visible over SMB as ${name}${addr} — serving ${String(n)} ${n === 1 ? "share" : "shares"}${to}.`;
    }
    case "starting":
      return `Also visible over SMB as ${name} — starting…`;
    case "error":
      return `Windows / SMB on the Yore LAN: error — ${status.reason ?? "the server stopped"}`;
    case "unavailable":
      return `Windows / SMB on the Yore LAN: unavailable — ${status.reason ?? "no SMB here"}`;
    case "off":
      return status.reason
        ? `Windows / SMB on the Yore LAN: off — ${status.reason}`
        : "Windows / SMB on the Yore LAN: off — starts when a virtual machine joins the Yore LAN.";
  }
}

/** Active SMB connections line, "" when none. */
export function smbClientsLine(status: SmbStatus, timeOf: (ms: number) => string): string {
  if (status.state !== "serving" || !status.clients.length) return "";
  return `Connected: ${status.clients.map((c) => `:${String(c.port)} (since ${timeOf(c.since)})`).join(", ")}`;
}

const hint = (text: string): Text =>
  new Text().style("inline").size(13).lineHeight(1.45).foreground(fg(0.55)).text(text);

// The header band shared by every service tab (File Sharing, Remote Shell,
// and Web Site — see ./server-view.ts): icon + name + description on the
// left, live LED + labeled enable checkbox on the right. Exported so
// server-view.ts's Web Site tab reuses the exact recipe with its own
// "Serving" checkbox label instead of duplicating it.
export function serviceHeader(opts: {
  icon: string;
  name: string;
  desc: string;
  on: ReadSignal<boolean>;
  tooltip: string;
  /** Checkbox label — defaults to "Enabled"; Web Site uses "Serving". */
  checkboxLabel?: string;
  onToggle: (on: boolean) => void;
}): Box {
  return new Box()
    .flexNone()
    .flexRow()
    .gap(10)
    .items("center")
    .padX(14)
    .padY(12)
    .background(accent(0.08))
    .borderBottom(accent(0.25))
    .child(iconTile(opts.icon, 40, 22))
    .child(
      new Box()
        .flexCol()
        .gap(2)
        .grow()
        .minW(0)
        .child(new Text().style("bold").size(18).letterSpacing(0.04).text(opts.name))
        .child(
          new Text().style("inline").size(14).lineHeight(1.35).foreground(fg(0.6)).text(opts.desc),
        ),
    )
    .child(led(opts.on))
    .child(
      new Checkbox(opts.checkboxLabel ?? "Enabled")
        .m(0)
        .flexNone()
        .tooltip(opts.tooltip)
        .bindChecked(opts.on)
        .onChange(opts.onToggle),
    );
}

export function buildSharingTabs(): SharingTabsHandle {
  // Init from the sync getters (net-fs bootstrap may already have loaded the
  // identity record by the time this view mounts) and subscribe to the bus
  // properties for external changes (net-fs bootstrap `quit` sets sharing
  // off; shell-server bootstrap likewise) — same pattern as server-view.ts's
  // `servingEnabledProp` subscription, so the LED never flashes off→on.
  const enabled = signal(getSharingEnabledSync());
  const shellOn = signal(getShellServingSync());
  const remoteOn = signal(remoteDesktopEnabled.get());
  const remoteAvailability = signal(remoteDesktopAvailability());
  const remoteClipboard = signal<ClipboardSyncMode>(remoteDesktopClipboardSync.get());
  const remoteMaxViewers = signal(String(remoteDesktopMaxViewers.get()));
  const remoteAllowResize = signal(remoteDesktopAllowResize.get());
  const remoteAudio = signal(remoteDesktopAudioEnabled.get());
  const remotePointerLock = signal(remoteDesktopAllowPointerLock.get());
  const folders = signal<string[]>([]);
  /** Those that wait for their disk, and are not shared until it answers. */
  const silent = signal<string[]>(silentPathsProp.get());
  onCleanup(
    silentPathsProp.on((paths, before) => {
      silent.set(paths);
      if (before) void refreshFolders();
    }),
  );
  // Known only once the kept identity is read, which may be after the window opens.
  const computer = signal(hostnameProp.get());
  onCleanup(
    hostnameProp.on((name) => {
      computer.set(name);
    }),
  );
  let noticeListener: ((text: string) => void) | null = null;

  onCleanup(
    sharingEnabledProp.on(() => {
      enabled.set(getSharingEnabledSync());
    }),
  );
  onCleanup(
    shellServingEnabledProp.on(() => {
      shellOn.set(getShellServingSync());
    }),
  );
  onCleanup(
    remoteDesktopEnabled.on(() => {
      remoteOn.set(remoteDesktopEnabled.get());
    }),
  );
  onCleanup(
    remoteDesktopClipboardSync.on(() => {
      remoteClipboard.set(remoteDesktopClipboardSync.get());
    }),
  );
  onCleanup(
    remoteDesktopMaxViewers.on(() => {
      remoteMaxViewers.set(String(remoteDesktopMaxViewers.get()));
    }),
  );
  onCleanup(
    remoteDesktopAllowResize.on(() => {
      remoteAllowResize.set(remoteDesktopAllowResize.get());
    }),
  );
  onCleanup(
    remoteDesktopAudioEnabled.on(() => {
      remoteAudio.set(remoteDesktopAudioEnabled.get());
    }),
  );
  onCleanup(
    remoteDesktopAllowPointerLock.on(() => {
      remotePointerLock.set(remoteDesktopAllowPointerLock.get());
    }),
  );
  onCleanup(
    onRemoteDesktopAvailabilityChanged(() => {
      remoteAvailability.set(remoteDesktopAvailability());
    }),
  );

  function notify(text: string): void {
    noticeListener?.(text);
  }

  async function refreshFolders(): Promise<void> {
    folders.set(await getSharedPaths());
  }

  async function refresh(): Promise<void> {
    enabled.set(getSharingEnabledSync());
    shellOn.set(getShellServingSync());
    remoteOn.set(remoteDesktopEnabled.get());
    remoteClipboard.set(remoteDesktopClipboardSync.get());
    remoteMaxViewers.set(String(remoteDesktopMaxViewers.get()));
    remoteAllowResize.set(remoteDesktopAllowResize.get());
    remoteAudio.set(remoteDesktopAudioEnabled.get());
    remotePointerLock.set(remoteDesktopAllowPointerLock.get());
    remoteAvailability.set(remoteDesktopAvailability());
    await getSharingEnabled(); // ensures identity is loaded — the prop subscription above updates `enabled`
    await refreshFolders();
  }

  // ── actions ──

  async function toggleSharing(on: boolean): Promise<void> {
    if (
      !on &&
      (!(await confirmMacWritesStop("Turn File Sharing Off")) ||
        !(await confirmSmbWritesStop("Turn File Sharing Off")))
    ) {
      // Cancelled: put the header's checkbox back (it follows `enabled`,
      // which never changed, so nudge it through a change and back).
      enabled.set(false);
      enabled.set(true);
      return;
    }
    await setSharingEnabled(on);
    // `enabled` updates via the sharingEnabledProp subscription above.
    notify(on ? "File sharing on." : "File sharing off.");
  }

  // Only the virtual network of the desktop's machines has telnet and SSH.
  const onLan = canOffer("virtual-lan");
  function toggleShell(on: boolean): void {
    setShellServing(on);
    // `shellOn` updates via the shellServingEnabledProp subscription above.
    notify(
      on
        ? `Remote shell on${onLan ? " (telnet :23, ssh :22, YoreNet)" : ""}.`
        : "Remote shell off.",
    );
  }

  function toggleRemote(on: boolean): void {
    if (setRemoteDesktopEnabled(on))
      notify(on ? "Remote Desktop sharing on." : "Remote Desktop sharing off.");
  }

  const extras = canOffer("remote-desktop-extras");
  const remoteDesktopWidget = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(
      serviceHeader({
        icon: "monitor",
        name: "Remote Desktop",
        desc: "Let a neighbor request a view of this Yore desktop.",
        on: remoteOn,
        tooltip: "Allow Remote Desktop requests",
        onToggle: toggleRemote,
      }),
    )
    .child(
      new Box()
        .flexCol()
        .gap(10)
        .padX(14)
        .padY(14)
        .child(
          new Text()
            .style("inline")
            .size(13)
            .lineHeight(1.45)
            .foreground(fg(0.55))
            .bindText(computed(() => remoteStatusText(remoteOn.get(), remoteAvailability.get()))),
        )
        .child(
          new Button("Copy 10-minute invite link").onClick(() => {
            void createRemoteDesktopInvite()
              .then(async (link) => {
                await copyText(link);
                notify("Remote Desktop invite copied. Viewing still needs your approval.");
              })
              .catch((error: unknown) => {
                notify(errorText(error));
              });
          }),
        )
        .child(
          new Button("Stop current session").onClick(() => {
            const current = activeRemoteDesktopSessions();
            if (current.length > 0) {
              stopRemoteDesktopSession();
              notify(
                current.length > 1
                  ? `Stopped ${String(current.length)} Remote Desktop sessions.`
                  : "Remote Desktop session stopped.",
              );
            } else notify("No Remote Desktop session is active.");
          }),
        )
        .child(
          new Box()
            .flexRow()
            .items("center")
            .gap(8)
            .child(new Text("Clipboard sync:").style("inline").size(13).foreground(fg(0.85)))
            .child(
              new Select([
                { value: "off", label: "Off" },
                {
                  value: "host-to-client",
                  // (There a viewer who only looks gets nothing.)
                  label: extras ? "Host to viewers" : "Host to controller",
                },
                { value: "client-to-host", label: "Controller to host" },
                { value: "bidirectional", label: "Bidirectional" },
              ])
                .bindValue(remoteClipboard)
                .onChange((value) => {
                  if (
                    value === "off" ||
                    value === "host-to-client" ||
                    value === "client-to-host" ||
                    value === "bidirectional"
                  )
                    setRemoteDesktopClipboardSync(value);
                }),
            ),
        )
        .child(
          new Box()
            .flexRow()
            .items("center")
            .gap(8)
            .child(
              new Text("Max simultaneous viewers:").style("inline").size(13).foreground(fg(0.85)),
            )
            .child(
              new Select([
                { value: "1", label: "1" },
                { value: "2", label: "2" },
                { value: "4", label: "4" },
                { value: "8", label: "8" },
              ])
                .bindValue(remoteMaxViewers)
                .onChange((value) => {
                  const parsed = Number.parseInt(value, 10);
                  if (Number.isSafeInteger(parsed)) setRemoteDesktopMaxViewers(parsed);
                }),
            ),
        )
        .child(
          new Checkbox("Allow controlling viewer to resize virtual display")
            .hidden(!extras)
            .bindChecked(remoteAllowResize)
            .onChange((on) => {
              setRemoteDesktopAllowResize(on);
            }),
        )
        .child(
          new Checkbox("Forward desktop audio to viewers")
            .hidden(!extras)
            .bindChecked(remoteAudio)
            .onChange((on) => {
              setRemoteDesktopAudioEnabled(on);
            }),
        )
        .child(
          new Checkbox("Forward pointer lock for relative-motion games")
            .hidden(!extras)
            .bindChecked(remotePointerLock)
            .onChange((on) => {
              setRemoteDesktopAllowPointerLock(on);
            }),
        ),
    )
    .child(
      new Box()
        .flexCol()
        .minH(0)
        .gap(2)
        .padB(10)
        .child(peerLists(remoteDesktopPeers, forgetRemoteDesktopPeer, REMOTE_DESKTOP_GRANTS)),
    );

  async function addFolder(): Promise<void> {
    const picked = await openFolderDialog({
      title: "Add Shared Folder",
      folder: folder("home"),
      okLabel: "Share",
    });
    if (!picked) return;
    // Neighbors see the home folder's folders and nothing else.
    if (picked !== folder("home") && !picked.startsWith(`${folder("home")}/`)) {
      notify("Only a folder in your home folder can be shared.");
      return;
    }
    // A new folder restarts the AppleShare server (Macs see the new volume
    // list only then): ask first if a Mac is copying a file here.
    if (!(await confirmMacWritesStop("Share Folder"))) return;
    if (!(await confirmSmbWritesStop("Share Folder"))) return;
    const result = await addSharedFolder(picked);
    if (result === "reserved") {
      notify("Can't share " + picked + ".");
      return;
    }
    if (result === "duplicate") {
      notify("Already on the list.");
      return;
    }
    await refreshFolders();
    notify(result === "added" ? `Added ${picked}.` : `Sharing ${picked} was stopped meanwhile.`);
  }

  async function removeFolder(path: string): Promise<void> {
    if (!(await confirmMacWritesStop("Stop Sharing"))) return;
    if (!(await confirmSmbWritesStop("Stop Sharing"))) return;
    await removeSharedFolder(path);
    await refreshFolders();
    notify("Removed " + path + ".");
  }

  // ── File Sharing tab ──

  const fileSharingHeader = serviceHeader({
    icon: "folder",
    name: "File Sharing",
    desc: "Your computer appears in Neighbors; peers browse the folders below.",
    on: enabled,
    tooltip: "Enable file sharing",
    onToggle: (on) => void toggleSharing(on),
  });

  const server = folderSharing();
  const others = server && networkFolders(server, () => computer.get());

  const folderRows = each(
    computed((): (string | { readonly silent: string })[] => {
      const all = [...folders.get(), ...silent.get().map((path) => ({ silent: path }))];
      return all.length ? all : [" empty"];
    }),
    (row) => {
      if (row === " empty") return new EmptyState("No folders shared.").padY(8);
      const path = typeof row === "string" ? row : row.silent;
      return removableRow(
        "folder",
        typeof row === "string" ? path : `${path} (not reachable)`,
        "Stop sharing",
        () => void removeFolder(path),
        typeof row === "string" ? others?.changeBox(path) : undefined,
      );
    },
  )
    .flexCol()
    // Natural height with a scroll cap — growing this list instead pins the
    // Add Folder row to the window bottom with a void above it (a resizable
    // window has far more slack than the old shrink-to-fit Sharing panel).
    .maxH(300)
    .scrollY();

  // The folders block dims (and stops taking clicks) while File Sharing is
  // off, so the relationship to the header's checkbox reads at a glance.
  const foldersBlock = new Box()
    .flexCol()
    .minH(0)
    .gap(2)
    .padY(10)
    .motion(["opacity"], 120)
    .bindOpacity(computed(() => (enabled.get() ? 1 : 0.45)))
    .bindPointerEnabled(enabled)
    .child(folderRows)
    .child(
      new Box()
        .flexNone()
        .flexRow()
        .gap(8)
        .padX(14)
        .padT(6)
        .child(hint("Peers can browse & drop files.").grow())
        .child(
          new Button()
            .icon("plus", "Add Folder…")
            .flexNone()
            .onClick(() => void addFolder()),
        ),
    );

  if (others) foldersBlock.child(others.widget);

  // The AppleTalk file server (sdk/system/appletalk.ts) offers the same
  // folders to classic Macs in Machines; its state, one line.
  const appleTalk = signal(appleTalkStatus.get());
  onCleanup(
    appleTalkStatus.on((next) => {
      appleTalk.set(next);
    }),
  );
  const macsLine = computed(() => appleTalkMacsLine(appleTalk.get(), timeText));
  const appleTalkRow = new Box()
    .flexNone()
    .flexRow()
    .gap(6)
    .padX(14)
    .padB(10)
    .child(new Icon("server").flexNone().foreground(fg(0.55)))
    .child(
      new Box()
        .flexCol()
        .grow()
        .minW(0)
        .child(hint("").bindText(computed(() => appleTalkLine(appleTalk.get()))))
        .child(
          hint("")
            .bindText(macsLine)
            .bindVisible(computed(() => macsLine.get() !== "")),
        ),
    );

  const smb = signal(smbStatus.get());
  onCleanup(
    smbStatus.on((next) => {
      smb.set(next);
    }),
  );
  const smbConnsLine = computed(() => smbClientsLine(smb.get(), timeText));
  const smbRow = new Box()
    .flexNone()
    .flexRow()
    .gap(6)
    .padX(14)
    .padB(10)
    .child(new Icon("server").flexNone().foreground(fg(0.55)))
    .child(
      new Box()
        .flexCol()
        .grow()
        .minW(0)
        .child(hint("").bindText(computed(() => smbLine(smb.get()))))
        .child(
          hint("")
            .bindText(smbConnsLine)
            .bindVisible(computed(() => smbConnsLine.get() !== "")),
        ),
    );

  const fileSharingWidget = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(fileSharingHeader)
    .child(foldersBlock);
  // Only where the desktop itself keeps the virtual network its machines are on.
  if (onLan) fileSharingWidget.child(appleTalkRow).child(smbRow);
  else for (const row of [appleTalkRow, smbRow]) row.dispose();

  // ── Remote Shell tab ──

  const remoteShellHeader = serviceHeader({
    icon: "terminal",
    name: "Remote Shell",
    desc: onLan
      ? "Guests telnet (:23) / ssh (:22) in; peers open a Remote tab (consent required)."
      : "Someone at another computer opens one in its Terminal, once you let them.",
    on: shellOn,
    tooltip: "Allow remote shell",
    onToggle: (on) => {
      toggleShell(on);
    },
  });

  const shellHints = (
    onLan
      ? [
          "Telnet (:23) is plaintext; ssh (:22) is encrypted and host-keyed — prefer " +
            "ssh where possible. A YoreNet request asks you first, naming the " +
            "requester, unless you trusted or blocked them below.",
          "Off by default. SSH uses a persisted host key; with no password set, " +
            "auth is open on the LAN (encrypted, host-keyed).",
        ]
      : [
          "You are asked each time, unless you trusted or blocked them below. Whoever " +
            "has a shell can do everything you can.",
          "A shell ends when the screen locks or the screen saver starts.",
        ]
  ).map((text) => hint(text));

  const shellAccessPanel = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .gap(8)
    .padX(14)
    .padY(12)
    .motion(["opacity"], 120)
    .bindOpacity(computed(() => (shellOn.get() ? 1 : 0.45)))
    .bindPointerEnabled(shellOn)
    .children(shellHints)
    .child(peerLists(shellPeers, forgetShellPeer, {}));

  const remoteShellWidget = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(remoteShellHeader)
    .child(shellAccessPanel);

  return {
    remoteDesktopWidget,
    remoteOn,
    fileSharingWidget,
    remoteShellWidget,
    sharingOn: enabled,
    shellOn,
    onNotice: (fn) => {
      noticeListener = fn;
    },
    refresh,
  };
}
