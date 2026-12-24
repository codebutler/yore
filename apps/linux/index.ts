import { bootFallbackMessage, createBootFallback, resetSelectedEngine } from "./engine-actions.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// apps/linux/index.js — the Linux app (ticket #74, V2, docs/linux.md §13.1).
//
// The app IS the kernel service: launching it (or first use of the Terminal
// app's "Linux" shell) boots a real linux-wasm kernel ONCE and keeps it
// resident — a tray icon survives every window closing (booting is expensive)
// and is what keeps the registry record alive. "Shut Down" stops the kernel.
//
// It owns NO windows. Terminal windows are the Terminal app's (app:"terminal");
// its "Linux" session provider reaches this app's published openConsole()
// intent via loadAppModule — the network-service pattern (ensureOnline-style
// auto-connect): first use boots the kernel on demand, later uses share it.
// Kernel boot + console multiplexing live in sdk/lib/linux.js.

import { registerService, quitApp, openApp, APPS } from "../../sdk/system/apps.ts";
import { Terminal } from "../../sdk/system/scripting/clients.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
import { engineMenuModel } from "./engine-menu.ts";
import { Box, Checkbox, Menu, Text } from "../../sdk/gui/toolkit.ts";
import { onPageHide } from "../../sdk/system/lifecycle.ts";
import * as tray from "../../sdk/system/tray.ts";
import * as vfs from "../../sdk/system/files.ts";
import { openEntry } from "../../sdk/system/files/opener.ts";
import { copyText, getClipboardText } from "../../sdk/system/clipboard.ts";
import { notify, notifyProgress } from "../../sdk/system/notify.ts";
import { createLinuxService } from "../../sdk/lib/linux.ts";
import { presentLinuxBootProgress } from "../../sdk/lib/linux/boot.ts";
import { collectApplications, groupApplications } from "../../sdk/lib/linux/boot.ts";
import { HVC_CONSOLES } from "../../vendor/linux-wasm/runtime/index.ts";
import { confirmDialog, customDialog } from "../../sdk/system/dialog.ts";
import {
  linuxModeLabel,
  loadLinuxMode,
  saveLinuxMode,
  type LinuxEngineChoice,
} from "../../sdk/lib/linux/boot.ts";

const TRAY_ID = "linux";

// Minimal shape consumed from vfs.list() when walking the guest's live
// share/applications/ mount — only the fields applicationItems() reads.
interface DesktopFileEntry {
  name?: string;
  path: string;
}

export function create() {
  let selectedMode = loadLinuxMode();
  let bootToast: ReturnType<typeof notifyProgress> | null = null;

  function onBootProgress(progress: Parameters<typeof presentLinuxBootProgress>[0]) {
    const presentation = presentLinuxBootProgress(progress);
    if (!bootToast && !presentation.finished) {
      bootToast = notifyProgress(presentation.text, { title: presentation.title });
    }
    if (presentation.finished) {
      const toast = bootToast;
      bootToast = null;
      if (tray.has(TRAY_ID)) tray.update(TRAY_ID, { label: "Linux", attention: false });
      if (
        progress.stage === "stopped" ||
        (progress.stage === "error" && progress.fallbackOffered)
      ) {
        toast?.dismiss();
        return;
      }
      if (toast) toast.done(presentation.text);
      else if (presentation.failed) notify(presentation.text, { title: presentation.title });
      return;
    }
    bootToast?.update({
      text: presentation.text,
      value: presentation.value,
      max: presentation.max,
    });
    if (tray.has(TRAY_ID)) {
      tray.update(TRAY_ID, { label: presentation.text, attention: true });
    }
  }

  // /Ctl desktop-control seams (ticket #74 §10): read generates, write acts.
  // The guest drives these over AF_VSOCK via the `pcctl` agent: `pcctl open calc`
  // launches an app, `pcctl clipget` reads pc's clipboard, `pcctl notify hi`
  // posts a toast (see sdk/lib/emulator/internal/guest-ctl).
  const ctl = {
    openApp: (id: string) => openApp(id),
    openPath: async (p: string) => {
      // Inside Linux the file lives at /mnt/yore/…; map it back to the pc VFS path.
      const path = p.startsWith("/mnt/yore/")
        ? p.slice("/mnt/yore".length)
        : p === "/mnt/yore"
          ? "/"
          : p;
      const entry = await vfs.stat(path);
      if (entry) await openEntry(entry);
      else notify(`Can't open "${p}" — not found`, { title: "Linux" });
    },
    isAppId: (s: PropertyKey) => Object.hasOwn(APPS, s),
    getClipboard: () => getClipboardText(),
    setClipboard: (s: string) => copyText(s),
    notify: (s: string) => notify(s, { title: "Linux" }),
  };
  const kernel = createLinuxService({
    ctl,
    engine: () => selectedMode,
    onBootProgress,
    onStartTrouble: (message, signal) =>
      confirmDialog(message, {
        title: "Linux",
        okLabel: "Try Again",
        cancelLabel: "Keep Waiting",
        defaultButton: "cancel",
        signal,
      }),
  });

  let unbindPageHide: (() => void) | null = onPageHide(() => {
    kernel.flushCachedDiskOnPageHide();
  });

  // Linux has no window of its own — it lives in the tray, and these confirms
  // are raised from the tray menu, so they stay centered screen modals.
  async function selectMode(mode: LinuxEngineChoice) {
    if (mode === selectedMode) return;
    if (kernel.isStarting()) {
      notify("Linux is still starting. Switch modes after startup completes.", { title: "Linux" });
      return;
    }
    if (kernel.isBooted()) {
      const ok = await confirmDialog(
        `Switching to ${linuxModeLabel(mode)} will shut down Linux and end all guest processes.`,
        { title: "Switch Linux Mode", okLabel: "Shut Down & Switch", cancelLabel: "Cancel" },
      );
      if (!ok) return;
      await kernel.shutdown();
    }
    selectedMode = mode;
    saveLinuxMode(mode);
    notify(`Linux will use ${linuxModeLabel(mode)} on the next boot.`, { title: "Linux" });
  }

  // Tool-loading indicator (#141): the first exec of a big tool (nix.wasm ~16MB,
  // clang.wasm ~57MB) downloads + compiles it (tens of seconds); after that it's
  // cached and instant. Surface that one-time wait on the tray icon (live label +
  // attention pulse) plus a start/ready toast, so it doesn't look frozen. Cached
  // execs produce no activity, so the indicator only shows on a genuine load.
  const fmtMB = (n: number) => (n / 1048576).toFixed(1) + " MB";
  /** @type {{ tool: string, handle: ReturnType<typeof notifyProgress> } | null} */
  let load: { tool: string; handle: ReturnType<typeof notifyProgress> } | null = null;
  kernel.onActivity(
    (
      a: {
        total: number;
        phase: "download" | "preparing";
        tool: string;
        loaded: number;
      } | null,
    ) => {
      if (!a) {
        if (tray.has(TRAY_ID)) tray.update(TRAY_ID, { label: "Linux", attention: false });
        if (load) {
          load.handle.done(`${load.tool} ready`);
          load = null;
        }
        return;
      }
      // Only surface sizable loads (a few hundred KB of cc-sysroot isn't worth it);
      // unknown size (no content-length) still shows as an indeterminate bar.
      if (a.total && a.total < 2 * 1048576) return;
      const text =
        a.phase === "preparing"
          ? `Preparing ${a.tool}…`
          : a.total
            ? `Loading ${a.tool}…  ${fmtMB(a.loaded)} / ${fmtMB(a.total)}`
            : `Loading ${a.tool}…`;
      if (tray.has(TRAY_ID)) tray.update(TRAY_ID, { label: text, attention: true });
      if (!load || load.tool !== a.tool) {
        if (load) load.handle.dismiss();
        load = { tool: a.tool, handle: notifyProgress(text, { title: "Linux" }) };
      }
      // Download → a real bar; preparing/unknown-size → indeterminate (omit value).
      load.handle.update({
        text,
        value: a.phase === "download" && a.total ? a.loaded : undefined,
        max: a.total || undefined,
      });
    },
  );

  // The tray icon's presence is what keeps this app — and the resident kernel —
  // alive (registry keepsRunning()); there are no windows to keep it. Idempotent.
  function ensureTray() {
    tray.add({
      id: TRAY_ID,
      label: "Linux",
      icon: "px-linux",
    });
    tray.onClick(TRAY_ID, openTrayMenu);
    tray.onContextMenu(TRAY_ID, openTrayMenu);
    registerService(TRAY_ID, {
      isActive: () => kernel.isBooted(),
      usesPackage: (pkgId) => {
        const active = kernel.activeEngine?.() ?? null;
        if (!active) return false;
        if (pkgId === "linux-debian") return active === "debian";
        if (pkgId === "linux") return active !== "debian";
        return true;
      },
    });
  }

  // ── Guest app launcher (issue #472) ────────────────────────────────────
  // The Applications submenu reads the selected guest's .desktop entries from
  // the live /Linux mount on every open. Entries group by GNOME/KDE category.
  /** Category folder → px- glyph (menu items must never fall back to text). */
  const CATEGORY_ICONS: Record<string, string> = {
    Games: "px-gamepad",
    Accessories: "px-toolcase",
    Graphics: "px-image",
    "Sound & Video": "px-music",
    Internet: "px-globe",
    Office: "px-briefcase",
    Programming: "px-notebook",
    Education: "px-book",
    Science: "px-book",
    Settings: "px-settings-cog",
    "System Tools": "px-cpu",
    Other: "px-blocks",
  };

  async function applicationItems(): Promise<Menu[]> {
    let entries: DesktopFileEntry[];
    try {
      // The live mount is the source of truth — consult it first, and use the
      // kernel state only to word the placeholder when it isn't there.
      entries = (await vfs.list(kernel.applicationsDir())) as DesktopFileEntry[];
    } catch {
      return [
        new Menu(
          kernel.isBooted()
            ? // Booted but /Linux (or the profile dir) isn't there — the image
              // predates the guest's ninepd file server, or it hasn't dialed in.
              "Guest filesystem not available in this image"
            : "Start Linux to load applications",
        ).enabled(false),
      ];
    }
    const files = [];
    for (const entry of entries) {
      const e: unknown = entry;
      if (typeof e !== "object" || e === null) continue;
      const name = "name" in e ? e.name : undefined;
      const path = "path" in e ? e.path : undefined;
      if (typeof name !== "string" || !name.endsWith(".desktop")) continue;
      try {
        if (typeof path !== "string") continue;
        files.push({ file: name, text: await (await vfs.readBlob(path)).text() });
      } catch {
        /* entry vanished between list and read — skip */
      }
    }
    const groups = groupApplications(collectApplications(files));
    if (!groups.length) return [new Menu("No applications installed").enabled(false)];
    return groups.map((g) =>
      new Menu(g.category)
        .icon(CATEGORY_ICONS[g.category] || "px-blocks")
        .replaceItems(
          g.apps.map((a) => new Menu(a.name).onClick(() => void launchGuestApp(a.cmd))),
        ),
    );
  }

  /** Tray-icon click handler; also a published intent (scripting/tests can
   *  open the real menu with a synthetic position). Idempotently ensures the
   *  tray icon exists, mirroring a real tray interaction.
   */
  function openTrayMenu(e: { x: number; y: number }) {
    ensureTray();
    // Applications is rebuilt from the live /Linux mount as it opens (the
    // open submenu fills in when the listing arrives).
    const applications = new Menu("Applications").icon("linux");
    applications.onOpen(() => {
      void applicationItems().then((items) => applications.replaceItems(items));
    });
    const model = engineMenuModel(selectedMode, Boolean(kernel.rollback));
    const mode = new Menu("Engine").replaceItems(
      model.engines.map((row) =>
        new Menu(row.label)
          .indicator(row.indicator)
          .checked(row.checked)
          .onClick(() => void selectMode(row.mode)),
      ),
    );
    openMenu(
      {
        menu: new Menu().replaceItems([
          new Menu("New Terminal").onClick(() => void openTerminal()),
          applications,
          mode,
          new Menu().separator(),
          ...(model.rollback ? [new Menu(model.rollback).onClick(() => void rollbackLinux())] : []),
          new Menu("Reset Linux…").onClick(() => void resetLinux()),
          new Menu("Shut Down Linux").onClick(() => void shutDownLinux()),
        ]),
        x: e.x,
        y: e.y,
      },
      desktopEnvironment(),
    );
  }

  async function shutDownLinux() {
    try {
      await kernel.shutdown();
    } catch (error) {
      console.error("[linux] shut down failed", error);
    }
    unbindPageHide?.();
    unbindPageHide = null;
    tray.remove(TRAY_ID);
    await quitApp(TRAY_ID);
  }

  async function resetLinux() {
    const engine = selectedMode;
    let deleteHome = false;
    const body = new Box()
      .flexCol()
      .gap(8)
      .children([
        new Text(
          engine === "debian"
            ? "Reset Debian and erase installed packages and system changes?"
            : "Reset both nix-wasm installations and erase installed packages, Nix stores, and boot generations?",
        ),
        new Checkbox("Also delete my home folder", false).onChange((value) => {
          deleteHome = value;
        }),
      ]);
    const dialog = customDialog({
      title: "Reset Linux",
      body,
      okLabel: "Reset",
      cancelLabel: "Cancel",
    });
    const choice = (await dialog.result()) === true && engine === selectedMode ? deleteHome : null;
    try {
      const result = await resetSelectedEngine(
        choice,
        (options) => kernel.reset(options),
        withBootFallback,
        () => kernel.ensureBooted(),
      );
      if (result === "reset") notify("Linux reset.", { title: "Linux" });
      if (result === "switched")
        notify("Switched to nix-wasm. Debian reset was interrupted.", { title: "Linux" });
    } catch (error) {
      console.error("[linux] reset failed", error);
      const message = error instanceof Error ? error.message : String(error);
      notify(`Couldn't reset Linux — ${message}`, { title: "Linux" });
    }
  }

  async function rollbackLinux() {
    const ok = await confirmDialog(
      "Shut down Linux and select the previous installed system generation? Files in your home directory are not changed.",
      { title: "Roll Back Linux", okLabel: "Shut Down & Roll Back", cancelLabel: "Cancel" },
    );
    if (!ok) return;
    try {
      if (!kernel.rollback) return;
      const selected = await kernel.rollback();
      notify(`Linux generation ${String(selected.generation)} will start on the next boot.`, {
        title: "Linux",
      });
    } catch (error) {
      console.error("[linux] rollback failed", error);
      const message = error instanceof Error ? error.message : String(error);
      notify(`Couldn't roll back Linux — ${message}`, { title: "Linux" });
    }
  }

  const withBootFallback = createBootFallback(
    (reason) =>
      confirmDialog(bootFallbackMessage(reason), {
        title: "Linux",
        okLabel: "Use nix-wasm",
        cancelLabel: "Cancel",
      }),
    (mode, persist) => {
      selectedMode = mode;
      if (persist) saveLinuxMode(mode);
    },
  );

  // Published intent: bind the next free hvc console as a TerminalSession,
  // booting the kernel on first use. The Terminal app's "Linux" shell provider
  // calls this via loadAppModule("linux") — never a cross-app import. Throws
  // when every console is in use (the tab renders the error).
  function openConsole() {
    ensureTray();
    if (kernel.isBooted() && !kernel.hasFreeConsole()) {
      throw new Error(`all ${String(HVC_CONSOLES)} Linux consoles are in use — close one first`);
    }
    return withBootFallback(() => kernel.openConsole());
  }

  // Open a Terminal window whose first tab runs the Linux shell. Terminal owns
  // the window (app:"terminal") — launcher/tray entry points are just this.
  function openTerminal() {
    return Terminal.openWith({ shell: "linux" });
  }

  // Published intent used by the tray. The selected engine boots on demand
  // and launches the app with the guest image's login environment.
  async function launchGuestApp(cmd: string) {
    ensureTray();
    try {
      await withBootFallback(
        () => kernel.launchGuestApp(cmd),
        async () => {
          await kernel.ensureBooted();
          notify("Switched to nix-wasm. Choose an application from its Applications menu.", {
            title: "Linux",
          });
        },
      );
    } catch (e) {
      console.error("[linux] launchGuestApp failed", e);
      const msg = e instanceof Error ? e.message : String(e);
      notify(`Couldn't launch "${cmd}" — ${msg}`, { title: "Linux" });
    }
  }

  // No windows of our own: every launch opens a fresh Linux-shell terminal
  // (matching Terminal's own new-window-per-launch behavior).
  const isVisible = () => false;
  async function show() {
    await openTerminal();
  }
  function hide() {}

  // Shut Down: quitApp → this onQuit → registry sweeps the tray icon record.
  // kernel.shutdown() hangs up any tabs still attached (they're Terminal's
  // windows — they stay open showing "[Linux has shut down]").
  function onQuit() {
    unbindPageHide?.();
    unbindPageHide = null;
    tray.remove(TRAY_ID);
    return kernel.shutdown();
  }

  return {
    show,
    hide,
    isVisible,
    onQuit,
    openConsole,
    launchGuestApp,
    openTrayMenu,
    shutDownLinux,
    resetLinux,
    rollbackLinux,
  };
}
