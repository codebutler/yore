// apps/aftertalk/view.ts — Pure YoreUI toolkit view for AfterTalk.
// DOM-free, zero CSS, zero raw browser APIs. All domain state lives in ./store.ts.

import {
  Badge,
  Box,
  Button,
  Checkbox,
  Command,
  EmptyState,
  Icon,
  Select,
  SplitView,
  StatusBar,
  Style,
  Text,
  accentColor as accent,
  each,
  foregroundColor as fg,
  successColor as success,
  transparentColor as transparent,
  windowColor,
  type Widget,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { computed } from "../../sdk/std/signal.ts";
import {
  acquireAppleTalkStation,
  afpMounts,
  appleTalkStatus,
  browseAfpDirectory,
  confirmMacWritesStop,
  discoverAppleTalk,
  listAfpMounts,
  listAfpVolumes,
  mkdirAfp,
  mountAfpShare,
  probeAppleTalkServer,
  readAfpFile,
  removeAfp,
  unmountAfpShare,
  writeAfpFile,
  type AfpItemInfo,
  type AfpVolumeInfo,
  type MountedAfpVolume,
} from "../../sdk/system/appletalk.ts";
import {
  confirmDialog,
  openFileDialog,
  openFolderDialog,
  promptDialog,
  saveFileDialog,
} from "../../sdk/system/dialog.ts";
import { folder, readBlob, write as vfsWrite } from "../../sdk/system/files.ts";
import { Filer } from "../../sdk/system/scripting/clients.ts";
import {
  fileSharing,
  setFileSharing,
  shareFolder,
  sharedFolders,
  unshareFolder,
} from "../../sdk/system/sharing.ts";
import { timeText } from "../../sdk/system/time-format.ts";
import { enable as enableVnet, isEnabled as isVnetEnabled } from "../../sdk/system/vnet.ts";
import {
  createAfterTalkStore,
  formatFileSize,
  type AfterTalkOps,
  type AfterTalkStore,
  type ServerTarget,
  type ServiceFilter,
} from "./store.ts";

export interface AfterTalkView {
  activate(): Promise<void>;
  dispose(): void;
}

function createLiveOps(): AfterTalkOps {
  return {
    acquireStation: () => acquireAppleTalkStation({ enableLan: true }),
    discover: (opts) => discoverAppleTalk(opts),
    probe: (target) => probeAppleTalkServer(target),
    listVolumes: (target, creds) => listAfpVolumes(target, creds),
    browseDir: (target, volume, path, creds) => browseAfpDirectory(target, volume, path, creds),
    readFile: (target, volume, path, creds) => readAfpFile(target, volume, path, creds),
    writeFile: (target, volume, path, bytes, creds) =>
      writeAfpFile(target, volume, path, bytes, creds),
    mkdir: (target, volume, path, creds) => mkdirAfp(target, volume, path, creds),
    remove: (target, volume, path, creds) => removeAfp(target, volume, path, creds),
    mount: (opts) => mountAfpShare(opts),
    unmount: (mountPath) => unmountAfpShare(mountPath),
    async readVfsBytes(path: string): Promise<Uint8Array> {
      const blob = await readBlob(path);
      return new Uint8Array(await blob.arrayBuffer());
    },
    async writeVfsBytes(path: string, bytes: Uint8Array): Promise<void> {
      const blob = new Blob([bytes.slice().buffer]);
      await vfsWrite(path, { type: "file", blob, size: blob.size });
    },
    openInFiler: (path) => Filer.openFolder({ path }),
    getStatus: () => appleTalkStatus.get(),
    onStatus: (fn) => appleTalkStatus.on(fn),
    getMounts: () => listAfpMounts(),
    onMounts: (fn) => afpMounts.on(fn),
    getFileSharing: () => fileSharing.get(),
    onFileSharing: (fn) => fileSharing.on(fn),
    async setFileSharing(on: boolean): Promise<boolean> {
      if (!on && !(await confirmMacWritesStop("Turn File Sharing Off"))) return false;
      await setFileSharing(on);
      return true;
    },
    getSharedFolders: () => sharedFolders.get(),
    onSharedFolders: (fn) => sharedFolders.on(fn),
    async shareFolder(path: string): Promise<string> {
      if (!(await confirmMacWritesStop("Share Folder"))) return "cancelled";
      return shareFolder(path);
    },
    async unshareFolder(path: string): Promise<void> {
      if (!(await confirmMacWritesStop("Stop Sharing"))) return;
      await unshareFolder(path);
    },
    isLanEnabled: () => isVnetEnabled(),
    enableLan: () => enableVnet({ persist: false }),
  };
}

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

function statusLed(active: () => boolean): Badge {
  const on = computed(active);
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

function formatDateCell(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16);
}

function afterTalkView(
  cx: ViewCx,
  store: AfterTalkStore,
): { root: Window; activate: () => Promise<void>; dispose: () => void } {
  const win = cx.window;

  async function promptConnect(): Promise<void> {
    const target = await promptDialog(
      "Enter an AppleTalk name, net.node address, or AFP/TCP host (for example 10.0.2.15:548):",
      {
        title: "Connect to Server",
        placeholder: "Quadra 650 or 10.0.2.15:548",
        okLabel: "Connect",
        cancelLabel: "Cancel",
        parent: win,
      },
    );
    if (!target) return;
    await store.connectAddress(target);
  }

  async function promptSignIn(): Promise<void> {
    const srv = store.selectedServer.get();
    if (!srv) return;
    const user = await promptDialog(`Sign in to “${srv.label}”. Leave blank to connect as Guest.`, {
      title: "Sign In",
      placeholder: "User name (blank for Guest)",
      okLabel: "Continue",
      cancelLabel: "Cancel",
      parent: win,
    });
    if (user === null) return;
    const trimmed = user.trim();
    if (!trimmed) {
      await store.setCredentials(undefined);
      return;
    }
    const password = await promptDialog(`Enter password for “${trimmed}” on ${srv.label}:`, {
      title: "Password",
      okLabel: "Sign In",
      cancelLabel: "Cancel",
      parent: win,
    });
    if (password === null) return;
    await store.setCredentials({ user: trimmed, password });
  }

  async function mountVolumeInteractive(vol: AfpVolumeInfo): Promise<void> {
    let volumePassword: string | undefined;
    if (vol.hasPassword) {
      const pw = await promptDialog(`Enter the volume password for “${vol.name}”:`, {
        title: "Volume Password",
        okLabel: "Mount",
        cancelLabel: "Cancel",
        parent: win,
      });
      if (pw === null) return;
      volumePassword = pw;
    }
    await store.mountVolumeByName(vol.name, { volumePassword });
  }

  async function promptNewFolder(): Promise<void> {
    const name = await promptDialog("New folder name:", {
      title: "New Folder",
      defaultValue: "Untitled Folder",
      okLabel: "Create",
      cancelLabel: "Cancel",
      parent: win,
    });
    if (!name) return;
    await store.createFolder(name);
  }

  async function promptUpload(): Promise<void> {
    const picked = await openFileDialog({
      title: "Upload File to AFP Volume",
      folder: folder("home"),
      okLabel: "Upload",
      parent: win,
    });
    if (!picked) return;
    const leaf = picked.slice(picked.lastIndexOf("/") + 1);
    if (!leaf) return;
    await store.uploadFile(picked, leaf);
  }

  async function promptDownload(entry: AfpItemInfo): Promise<void> {
    const dest = await saveFileDialog({
      title: "Save Copy to YoreFS",
      folder: folder("documents"),
      name: entry.name,
      okLabel: "Save",
      parent: win,
    });
    if (!dest) return;
    await store.downloadEntry(entry, dest);
  }

  async function confirmDelete(entry: AfpItemInfo): Promise<void> {
    const ok = await confirmDialog(`Delete “${entry.name}” from the remote AFP volume?`, {
      title: "Delete Item",
      okLabel: "Delete",
      cancelLabel: "Cancel",
      parent: win,
    });
    if (!ok) return;
    await store.deleteEntry(entry);
  }

  async function promptAddSharedFolder(): Promise<void> {
    const picked = await openFolderDialog({
      title: "Share Folder over AppleTalk",
      folder: folder("home"),
      okLabel: "Share",
      parent: win,
    });
    if (!picked) return;
    await store.addSharedFolder(picked);
  }

  // ── Commands & Toolbar ────────────────────────────────────────────────

  const refreshCmd = new Command("aftertalk.refresh", "Scan Network")
    .icon("reload")
    .group("Network")
    .tooltip("Scan the virtual LAN for AppleTalk services")
    .shortcut("mod+r")
    .onRun(() => {
      void store.scan();
    });

  const connectCmd = new Command("aftertalk.connect", "Connect to Server…")
    .icon("link")
    .group("Network")
    .tooltip("Connect by AppleTalk name, net.node, or AFP/TCP address")
    .shortcut("mod+k")
    .onRun(() => {
      void promptConnect();
    });

  const mountCmd = new Command("aftertalk.mount", "Mount Volume")
    .icon("hdd")
    .group("Volumes")
    .tooltip("Mount the selected AFP volume into YoreFS")
    .bindEnabled(
      computed(
        () =>
          store.mode.get() === "chooser" &&
          store.selectedVolume.get() !== null &&
          store.activeMountForSelectedVolume.get() === null,
      ),
    )
    .onRun(() => {
      const volName = store.selectedVolume.get();
      const vol = store.volumes.get().find((v) => v.name === volName);
      if (vol) void mountVolumeInteractive(vol);
    });

  const openFilerCmd = new Command("aftertalk.open-filer", "Open in Filer")
    .icon("external-link")
    .group("Volumes")
    .tooltip("Open mounted AFP volume in Filer")
    .bindEnabled(
      computed(
        () => store.activeMountForSelectedVolume.get() !== null || store.mounts.get().length > 0,
      ),
    )
    .onRun(() => {
      const target =
        store.activeMountForSelectedVolume.get()?.path ?? store.mounts.get()[0]?.path ?? null;
      if (target) void store.openMountedPath(target);
    });

  const sharingCmd = new Command("aftertalk.sharing", "File Sharing")
    .icon("share")
    .group("Server")
    .tooltip("Manage Yore AppleShare file sharing")
    .onRun(() => {
      store.setMode("sharing");
    });

  win.addCommand(refreshCmd);
  win.addCommand(connectCmd);
  win.addCommand(mountCmd);
  win.addCommand(openFilerCmd);
  win.addCommand(sharingCmd);

  win.toolbar(
    ["aftertalk.refresh", "aftertalk.connect", "aftertalk.mount", "aftertalk.open-filer"],
    {
      id: "main",
    },
  );
  win.titleCommands(["aftertalk.refresh", "aftertalk.connect", "separator", "aftertalk.sharing"]);

  // ── Left Sidebar ──────────────────────────────────────────────────────

  function serverRow(srv: ServerTarget): Box {
    const isSelected = computed(
      () => store.mode.get() === "chooser" && store.selectedServerId.get() === srv.id,
    );
    const row = new Box()
      .flexRow()
      .items("center")
      .gap(8)
      .padX(10)
      .padY(6)
      .cursor("pointer")
      .hover(new Style().background(accent(0.1)))
      .bindBackground(computed(() => (isSelected.get() ? accent(0.22) : transparent())))
      .onClick(() => {
        void store.selectServer(srv.id);
      })
      .child(
        new Icon(srv.transport === "dsi" ? "server" : "retro-pc")
          .w(16)
          .h(16)
          .flexNone()
          .foreground(accent(0.85)),
      )
      .child(
        new Box()
          .flexCol()
          .grow()
          .minW(0)
          .child(new Text(srv.label).style("inline").ellipsis().foreground(fg(0.95)))
          .child(
            new Text(`${srv.address} · ${srv.isSelf ? "This computer" : srv.type}`)
              .style("caption")
              .ellipsis()
              .foreground(fg(0.55)),
          ),
      );
    return row;
  }

  function mountedVolumeRow(m: MountedAfpVolume): Box {
    return new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .padX(10)
      .padY(5)
      .hover(new Style().background(accent(0.08)))
      .child(new Icon("hdd").w(14).h(14).flexNone().foreground(accent(0.85)))
      .child(
        new Box()
          .flexCol()
          .grow()
          .minW(0)
          .cursor("pointer")
          .onClick(() => {
            void store.openMountedPath(m.path);
          })
          .child(new Text(m.volume).style("inline").ellipsis().foreground(fg(0.95)))
          .child(
            new Text(`${m.path}${m.readOnly ? " (ro)" : ""}`)
              .style("caption")
              .ellipsis()
              .foreground(fg(0.55)),
          ),
      )
      .child(
        new Button()
          .look("ghost")
          .padX(4)
          .padY(2)
          .tooltip(`Eject ${m.volume}`)
          .onClick(() => {
            void store.ejectMount(m.path);
          })
          .child(new Icon("eject").w(12).h(12)),
      );
  }

  const filterSelect = new Select([
    { value: "AFPServer", label: "AppleShare (AFP)" },
    { value: "Workstation", label: "Workstations" },
    { value: "all", label: "All Services" },
  ])
    .bindValue(store.serviceFilter)
    .onChange((val) => {
      if (val === "AFPServer" || val === "Workstation" || val === "all") {
        store.setServiceFilter(val as ServiceFilter);
      }
    });

  const serverListSection = each(
    computed((): readonly (ServerTarget | "empty")[] => {
      const list = store.servers.get();
      return list.length > 0 ? list : ["empty"];
    }),
    (item): Widget =>
      item === "empty"
        ? new EmptyState(store.scanning.get() ? "Scanning…" : "No servers found").padY(12)
        : serverRow(item),
  )
    .flexCol()
    .grow()
    .minH(0)
    .scrollY();

  const mountedSection = each(
    computed((): readonly (MountedAfpVolume | "empty")[] => {
      const list = store.mounts.get();
      return list.length > 0 ? list : ["empty"];
    }),
    (item): Widget =>
      item === "empty"
        ? new Text("No mounted AFP volumes").style("caption").foreground(fg(0.5)).padX(10).padY(6)
        : mountedVolumeRow(item),
  )
    .flexCol()
    .maxH(150)
    .scrollY();

  const sharingNavSelected = computed(() => store.mode.get() === "sharing");
  const sharingNavRow = new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .padX(10)
    .padY(7)
    .cursor("pointer")
    .hover(new Style().background(accent(0.1)))
    .bindBackground(computed(() => (sharingNavSelected.get() ? accent(0.22) : transparent())))
    .onClick(() => {
      store.setMode("sharing");
    })
    .child(new Icon("share").w(16).h(16).flexNone().foreground(accent(0.85)))
    .child(
      new Box()
        .flexCol()
        .grow()
        .minW(0)
        .child(new Text("File Sharing").style("inline").foreground(fg(0.95)))
        .child(
          new Text()
            .style("caption")
            .foreground(fg(0.55))
            .bindText(
              computed(() => {
                const st = store.status.get();
                if (st.state === "serving") {
                  return st.address ? `Serving · ${st.address}` : "Serving";
                }
                return store.fileSharing.get() ? "Standby" : "Off";
              }),
            ),
        ),
    )
    .child(statusLed(() => store.status.get().state === "serving"));

  const sidebar = new Box()
    .flexCol()
    .fill()
    .minH(0)
    .background(accent(0.03))
    .borderRight(accent(0.2))
    .child(
      new Box()
        .flexNone()
        .flexCol()
        .gap(6)
        .padX(10)
        .padT(10)
        .padB(8)
        .borderBottom(accent(0.15))
        .child(new Text("CHOOSER").style("section").foreground(fg(0.6)))
        .child(filterSelect),
    )
    .child(serverListSection)
    .child(
      new Box()
        .flexNone()
        .flexCol()
        .borderTop(accent(0.18))
        .padT(8)
        .padB(4)
        .child(new Text("MOUNTED VOLUMES").style("section").padX(10).padB(4).foreground(fg(0.6)))
        .child(mountedSection),
    )
    .child(
      new Box()
        .flexNone()
        .flexCol()
        .borderTop(accent(0.18))
        .padT(6)
        .padB(6)
        .child(new Text("THIS COMPUTER").style("section").padX(10).padB(4).foreground(fg(0.6)))
        .child(sharingNavRow),
    );

  // ── Right Pane: Chooser & AFP Volume Browser ──────────────────────────

  function volumeChip(vol: AfpVolumeInfo): Box {
    const isSel = computed(() => store.selectedVolume.get() === vol.name);
    const mountedRec = computed(() => {
      const srv = store.selectedServer.get();
      if (!srv) return null;
      return (
        store.mounts
          .get()
          .find(
            (m) =>
              m.volume === vol.name &&
              (m.address === srv.address || m.server.toLowerCase() === srv.label.toLowerCase()),
          ) ?? null
      );
    });

    return new Box()
      .flexRow()
      .items("center")
      .gap(8)
      .padX(10)
      .padY(6)
      .border(accent(0.25))
      .bindBackground(computed(() => (isSel.get() ? accent(0.16) : accent(0.04))))
      .child(
        new Box()
          .flexRow()
          .items("center")
          .gap(6)
          .grow()
          .minW(0)
          .cursor("pointer")
          .onClick(() => {
            void store.selectVolume(vol.name);
          })
          .child(new Icon("hdd").w(16).h(16).flexNone().foreground(accent(0.85)))
          .child(new Text(vol.name).style("bold").ellipsis().foreground(fg(0.95)))
          .child(
            new Icon("lock")
              .w(12)
              .h(12)
              .flexNone()
              .foreground(fg(0.6))
              .bindVisible(computed(() => vol.hasPassword)),
          ),
      )
      .child(
        new Button()
          .look("ghost")
          .icon("external-link", "Open")
          .tooltip("Open in Filer")
          .flexNone()
          .bindVisible(computed(() => mountedRec.get() !== null))
          .onClick(() => {
            const m = mountedRec.get();
            if (m) void store.openMountedPath(m.path);
          }),
      )
      .child(
        new Button()
          .flexNone()
          .bindText(computed(() => (mountedRec.get() ? "Eject" : "Mount")))
          .onClick(() => {
            const m = mountedRec.get();
            if (m) void store.ejectMount(m.path);
            else void mountVolumeInteractive(vol);
          }),
      );
  }

  function fileRow(entry: AfpItemInfo): Box {
    const isSel = computed(() => store.selectedEntryPath.get() === entry.path);
    return new Box()
      .flexRow()
      .items("center")
      .gap(8)
      .padX(12)
      .padY(5)
      .cursor("pointer")
      .hover(new Style().background(accent(0.08)))
      .bindBackground(computed(() => (isSel.get() ? accent(0.2) : transparent())))
      .onClick(() => {
        store.selectEntry(entry.path);
      })
      .onDoubleClick(() => {
        if (entry.isDir) {
          void store.navigateTo(entry.path);
        } else {
          const mounted = store.activeMountForSelectedVolume.get();
          if (mounted) void store.openMountedPath(mounted.path);
          else void promptDownload(entry);
        }
      })
      .child(
        new Icon(entry.isDir ? "folder" : "file")
          .w(15)
          .h(15)
          .flexNone()
          .foreground(entry.isDir ? accent(0.85) : fg(0.7)),
      )
      .child(new Text(entry.name).style("inline").grow().minW(0).ellipsis().foreground(fg(0.95)))
      .child(
        new Text(entry.isDir ? "Folder" : entry.macType || "—")
          .style("caption")
          .w(54)
          .flexNone()
          .foreground(fg(0.55)),
      )
      .child(
        new Text(entry.isDir ? "—" : formatFileSize(entry.size))
          .style("caption")
          .w(74)
          .textAlign("right")
          .flexNone()
          .foreground(fg(0.65)),
      )
      .child(
        new Text(formatDateCell(entry.modifiedAt))
          .style("caption")
          .w(118)
          .textAlign("right")
          .flexNone()
          .foreground(fg(0.55)),
      );
  }

  const serverHeaderBand = new Box()
    .flexNone()
    .flexRow()
    .items("center")
    .gap(10)
    .padX(14)
    .padY(12)
    .background(accent(0.08))
    .borderBottom(accent(0.25))
    .child(iconTile("retro-pc", 40, 22))
    .child(
      new Box()
        .flexCol()
        .grow()
        .minW(0)
        .gap(2)
        .child(
          new Text()
            .style("bold")
            .size(18)
            .ellipsis()
            .bindText(computed(() => store.selectedServer.get()?.label ?? "")),
        )
        .child(
          new Text()
            .style("caption")
            .ellipsis()
            .foreground(fg(0.65))
            .bindText(
              computed(() => {
                const srv = store.selectedServer.get();
                const info = store.probeInfo.get();
                if (!srv) return "";
                const proto = srv.transport === "dsi" ? "AFP/TCP" : "EtherTalk";
                const parts = [`${proto} · ${srv.address}`];
                if (info?.machineType) parts.push(info.machineType);
                if (info?.afpVersions.length) parts.push(info.afpVersions.join(", "));
                parts.push(store.credentialsLabel.get());
                return parts.join(" · ");
              }),
            ),
        ),
    )
    .child(
      new Button()
        .icon("user", "Sign In…")
        .flexNone()
        .onClick(() => {
          void promptSignIn();
        }),
    );

  const volumesStrip = new Box()
    .flexNone()
    .flexCol()
    .gap(6)
    .padX(14)
    .padY(10)
    .borderBottom(accent(0.18))
    .child(new Text("VOLUMES").style("section").foreground(fg(0.6)))
    .child(
      each(
        computed((): readonly (AfpVolumeInfo | "empty")[] => {
          const list = store.volumes.get();
          return list.length > 0 ? list : ["empty"];
        }),
        (item): Widget =>
          item === "empty"
            ? new Text(store.busy.get() ? "Loading volumes…" : "No shared volumes listed.")
                .style("caption")
                .foreground(fg(0.55))
            : volumeChip(item),
      )
        .flexCol()
        .gap(6),
    );

  const browserActionBar = new Box()
    .flexNone()
    .flexRow()
    .items("center")
    .gap(6)
    .padX(12)
    .padY(6)
    .background(accent(0.04))
    .borderBottom(accent(0.15))
    .child(
      new Button()
        .look("tool")
        .icon("arrow-up")
        .tooltip("Go to parent folder")
        .bindEnabled(computed(() => store.currentPath.get() !== "/"))
        .onClick(() => {
          void store.navigateUp();
        }),
    )
    .child(
      new Text()
        .style("code")
        .grow()
        .minW(0)
        .ellipsis()
        .foreground(fg(0.9))
        .bindText(
          computed(() => {
            const vol = store.selectedVolume.get();
            if (!vol) return "Select a volume to browse";
            const mounted = store.activeMountForSelectedVolume.get();
            return mounted
              ? `${mounted.path}${store.currentPath.get() === "/" ? "" : store.currentPath.get()}`
              : `${vol}:${store.currentPath.get()}`;
          }),
        ),
    )
    .child(
      new Button()
        .look("tool")
        .icon("folder-plus")
        .tooltip("New folder")
        .bindEnabled(computed(() => store.selectedVolume.get() !== null))
        .onClick(() => {
          void promptNewFolder();
        }),
    )
    .child(
      new Button()
        .look("tool")
        .icon("upload")
        .tooltip("Upload file from YoreFS")
        .bindEnabled(computed(() => store.selectedVolume.get() !== null))
        .onClick(() => {
          void promptUpload();
        }),
    )
    .child(
      new Button()
        .look("tool")
        .icon("download")
        .tooltip("Download selected file to YoreFS")
        .bindEnabled(
          computed(() => {
            const e = store.selectedEntry.get();
            return e !== null && !e.isDir;
          }),
        )
        .onClick(() => {
          const e = store.selectedEntry.get();
          if (e && !e.isDir) void promptDownload(e);
        }),
    )
    .child(
      new Button()
        .look("tool")
        .icon("trash")
        .tooltip("Delete selected item")
        .bindEnabled(computed(() => store.selectedEntry.get() !== null))
        .onClick(() => {
          const e = store.selectedEntry.get();
          if (e) void confirmDelete(e);
        }),
    )
    .child(
      new Button()
        .look("tool")
        .icon("reload")
        .tooltip("Refresh folder")
        .bindEnabled(computed(() => store.selectedVolume.get() !== null))
        .onClick(() => {
          void store.refreshDirectory();
        }),
    );

  const fileListHeader = new Box()
    .flexNone()
    .flexRow()
    .items("center")
    .gap(8)
    .padX(12)
    .padY(4)
    .borderBottom(accent(0.15))
    .child(new Text("Name").style("section").grow().minW(0).foreground(fg(0.55)))
    .child(new Text("Type").style("section").w(54).flexNone().foreground(fg(0.55)))
    .child(
      new Text("Size").style("section").w(74).textAlign("right").flexNone().foreground(fg(0.55)),
    )
    .child(
      new Text("Modified")
        .style("section")
        .w(118)
        .textAlign("right")
        .flexNone()
        .foreground(fg(0.55)),
    );

  const fileListRows = each(
    computed((): readonly (AfpItemInfo | "empty")[] => {
      if (!store.selectedVolume.get()) return ["empty"];
      const list = store.entries.get();
      return list.length > 0 ? list : ["empty"];
    }),
    (item): Widget =>
      item === "empty"
        ? new EmptyState(
            !store.selectedVolume.get()
              ? "Select a volume above to browse its files."
              : store.busy.get()
                ? "Loading folder…"
                : "This folder is empty.",
          ).padY(24)
        : fileRow(item),
  )
    .flexCol()
    .grow()
    .minH(0)
    .scrollY();

  const chooserDetailPane = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .bindVisible(
      computed(() => store.mode.get() === "chooser" && store.selectedServer.get() !== null),
    )
    .child(serverHeaderBand)
    .child(volumesStrip)
    .child(browserActionBar)
    .child(fileListHeader)
    .child(fileListRows);

  const chooserEmptyPane = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .justify("center")
    .items("center")
    .gap(12)
    .padX(24)
    .padY(24)
    .bindVisible(
      computed(() => store.mode.get() === "chooser" && store.selectedServer.get() === null),
    )
    .child(new EmptyState("Select an AppleTalk server on the left, or connect by address.").padY(8))
    .child(
      new Box()
        .flexRow()
        .gap(8)
        .child(
          new Button().icon("reload", "Scan Network").onClick(() => {
            void store.scan();
          }),
        )
        .child(
          new Button().icon("link", "Connect to Server…").onClick(() => {
            void promptConnect();
          }),
        ),
    );

  // ── Right Pane: AppleShare File Sharing View ──────────────────────────

  const sharingHeader = new Box()
    .flexNone()
    .flexRow()
    .gap(10)
    .items("center")
    .padX(14)
    .padY(12)
    .background(accent(0.08))
    .borderBottom(accent(0.25))
    .child(iconTile("share", 40, 22))
    .child(
      new Box()
        .flexCol()
        .grow()
        .minW(0)
        .child(new Text("AppleShare File Sharing").style("bold").size(18))
        .child(
          new Text()
            .style("caption")
            .foreground(fg(0.6))
            .bindText(
              computed(() => {
                const st = store.status.get();
                if (st.state === "serving") {
                  return `Serving “${st.serverName ?? "Yore"}” at AppleTalk ${st.address ?? "—"}`;
                }
                if (st.state === "starting") return "Starting AppleShare server…";
                return st.reason ?? "Share YoreFS folders with Classic Macs on the virtual LAN.";
              }),
            ),
        ),
    )
    .child(statusLed(() => store.status.get().state === "serving"))
    .child(
      new Checkbox("Enabled")
        .m(0)
        .flexNone()
        .tooltip("Enable file sharing for Classic Macs and YoreNet neighbors")
        .bindChecked(store.fileSharing)
        .onChange((on) => {
          void store.toggleFileSharing(on);
        }),
    );

  const lanBanner = new Box()
    .flexNone()
    .flexRow()
    .items("center")
    .gap(10)
    .padX(14)
    .padY(8)
    .background(accent(0.06))
    .borderBottom(accent(0.2))
    .bindVisible(computed(() => !store.lanEnabled.get()))
    .child(new Icon("globe").w(16).h(16).flexNone().foreground(accent(0.85)))
    .child(
      new Text("The virtual LAN is currently off. Turn it on to speak AppleTalk.")
        .style("inline")
        .grow()
        .foreground(fg(0.85)),
    )
    .child(
      new Button("Turn On LAN").flexNone().onClick(() => {
        void store.turnOnLan();
      }),
    );

  const sharedFolderRows = each(
    computed((): readonly string[] => {
      const list = store.sharedFolders.get();
      return list.length > 0 ? list : ["__empty__"];
    }),
    (path): Widget =>
      path === "__empty__"
        ? new EmptyState("No shared folders yet.").padY(12)
        : new Box()
            .flexRow()
            .items("center")
            .gap(8)
            .padX(14)
            .padY(5)
            .hover(new Style().background(accent(0.08)))
            .child(new Icon("folder").w(16).h(16).flexNone().foreground(accent(0.85)))
            .child(new Text(path).style("inline").grow().minW(0).ellipsis().foreground(fg(0.95)))
            .child(
              new Button()
                .look("ghost")
                .padX(5)
                .padY(1)
                .tooltip(`Stop sharing ${path}`)
                .onClick(() => {
                  void store.removeSharedFolder(path);
                })
                .child(new Icon("cancel").w(12).h(12)),
            ),
  )
    .flexCol()
    .maxH(220)
    .scrollY();

  const connectedMacRows = each(
    computed((): readonly ({ session: number; address: string; since: number } | "empty")[] => {
      const macs = store.status.get().macs;
      return macs.length > 0 ? macs : ["empty"];
    }),
    (item): Widget =>
      item === "empty"
        ? new Text("No Classic Macs connected right now.")
            .style("caption")
            .foreground(fg(0.55))
            .padX(14)
            .padY(6)
        : new Box()
            .flexRow()
            .items("center")
            .gap(8)
            .padX(14)
            .padY(5)
            .child(new Icon("retro-pc").w(15).h(15).flexNone().foreground(accent(0.85)))
            .child(
              new Text(`AppleTalk ${item.address}`).style("inline").grow().foreground(fg(0.95)),
            )
            .child(
              new Text(`since ${timeText(item.since)}`)
                .style("caption")
                .flexNone()
                .foreground(fg(0.55)),
            ),
  )
    .flexCol()
    .maxH(160)
    .scrollY();

  const sharingPane = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .bindVisible(computed(() => store.mode.get() === "sharing"))
    .child(sharingHeader)
    .child(lanBanner)
    .child(
      new Box()
        .flexCol()
        .grow()
        .minH(0)
        .scrollY()
        .padY(10)
        .gap(10)
        .child(
          new Box()
            .flexRow()
            .items("center")
            .padX(14)
            .child(new Text("SHARED FOLDERS").style("section").grow().foreground(fg(0.6)))
            .child(
              new Button()
                .icon("plus", "Share Folder…")
                .flexNone()
                .onClick(() => {
                  void promptAddSharedFolder();
                }),
            ),
        )
        .child(sharedFolderRows)
        .child(
          new Box()
            .flexCol()
            .borderTop(accent(0.18))
            .padT(10)
            .child(
              new Text("CONNECTED CLASSIC MACS")
                .style("section")
                .padX(14)
                .padB(4)
                .foreground(fg(0.6)),
            )
            .child(connectedMacRows),
        ),
    );

  // ── Assemble SplitView + StatusBar ────────────────────────────────────

  const rightPane = new Box()
    .flexCol()
    .fill()
    .minH(0)
    .child(chooserDetailPane)
    .child(chooserEmptyPane)
    .child(sharingPane);

  const split = new SplitView(sidebar, rightPane, {
    persistKey: "aftertalk.sidebar.w",
    slotPx: 240,
    min: 180,
    max: 360,
  })
    .grow()
    .minH(0);

  const statusBar = new StatusBar()
    .child(new Text().style("caption").grow().minW(0).ellipsis().bindText(store.notice))
    .child(
      new Text()
        .style("caption")
        .flexNone()
        .foreground(fg(0.6))
        .bindText(
          computed(() => {
            const st = store.status.get();
            const mountCount = store.mounts.get().length;
            const addr = st.address ? `AppleTalk ${st.address}` : `AppleTalk: ${st.state}`;
            return `${addr} · ${String(mountCount)} mounted`;
          }),
        ),
    );

  win.flexCol().fill().background(windowColor()).child(split).child(statusBar);

  onCleanup(() => {
    store.dispose();
  });

  return {
    root: win,
    activate: () => store.activate(),
    dispose: () => {
      store.dispose();
    },
  };
}

export function buildAfterTalkView(
  window: Window,
  ops: AfterTalkOps = createLiveOps(),
): AfterTalkView {
  const store = createAfterTalkStore(ops);
  const { handle, dispose } = mountView(window, (cx) => afterTalkView(cx, store));
  return {
    activate: () => handle.activate(),
    dispose: () => {
      handle.dispose();
      dispose();
    },
  };
}
