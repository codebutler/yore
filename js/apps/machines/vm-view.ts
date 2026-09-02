// vm-view.ts — the per-running-VM window: a bare icon toolbar (pause/reset/
// power off), the guest screen host, and a status bar. The guest's actual
// display is a retained Canvas or TerminalSurface that the backend composes
// into the host Box. Native realization and drawing stay private to the
// renderer.
//
// The toolbar buttons are ICON-ONLY, direct children of `<yore-toolbar>` with no
// app-specific class (the classic `.vm-toolbar` rule carries no declarations
// beyond the adopted yore-toolbar/base.css chrome) — so `Button`'s defaults plus
// the adopted `yore-toolbar > button` sheet already reproduce the classic face;
// only `minW(0)`/`padX(10)`/the hover-active tint need restating (see the
// manager view.ts comment for the same base-sheet derivation).
//
// The status bar mirrors VirtualBox: the status text sits on the LEFT and a
// right-aligned cluster of small device indicators (hard disk, CD/DVD,
// network …) shows the guest's virtual hardware at a glance. The cluster is
// driven by the backend's `devices` list (set on the `devices` signal after
// boot); the CD/DVD indicator is clickable — it opens Insert CD Image and,
// once the host has confirmed media is present, Eject. When a backend reports
// IO via `onActivity`, the matching glyph flashes (same
// brightness-pop cadence as the network tray modem).

import { bindRetained } from "../../../sdk/gui/bind-retained.ts";
import { computed, effect, signal, type Signal } from "../../../sdk/gui/reactive.ts";
import { mountView } from "../../../sdk/gui/view.ts";
import { RBox as Box } from "../../../sdk/gui/widgets/box.ts";
import { RButton as Button } from "../../../sdk/gui/widgets/button.ts";
import { RIcon as Icon } from "../../../sdk/gui/widgets/icon.ts";
import { RInput as Input } from "../../../sdk/gui/widgets/input.ts";
import { RLabel as Label } from "../../../sdk/gui/widgets/label.ts";
import { RSpacer as Spacer } from "../../../sdk/gui/widgets/spacer.ts";
import { RSpan as Span } from "../../../sdk/gui/widgets/span.ts";
import { RSplitView as SplitView } from "../../../sdk/gui/widgets/split-view.ts";
import { RStatusBar as StatusBar } from "../../../sdk/gui/widgets/status-bar.ts";
import { RToolbar as Toolbar } from "../../../sdk/gui/widgets/toolbar.ts";
import {
  rAccent,
  rForeground,
  rHex,
  rRgb,
  rWindow,
  type PressSample,
} from "../../../sdk/gui/widgets/widget.ts";
import { RWindow as Window } from "../../../sdk/gui/widgets/window.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { openMenu } from "../../../sdk/gui/menu.ts";
import { TOOLS_DISCS } from "./tools-discs.ts";

/** One piece of the guest's virtual hardware (mirrors backend-types.ts's
 *  MachineDevice) — rendered as a small VirtualBox-style status-bar glyph. */
export type MachineDeviceKind = "hdd" | "cdrom" | "network" | "usb" | "audio" | "floppy";
export interface MachineDevice {
  kind: MachineDeviceKind;
  id?: string;
  label?: string;
}
export type DeviceActivityKey = {
  kind: MachineDeviceKind;
  id?: string;
};

function activityGenKey(kind: MachineDeviceKind, id?: string): string {
  return id ? `${kind}:${id}` : `${kind}:`;
}

export interface VmViewHandle {
  root: Window;
  statusText: Signal<string>;
  /** The guest's virtual hardware — index.ts sets this from the booted
   *  backend's VmHandle.devices, and the status bar renders the indicator
   *  cluster from it. Empty until (and unless) a backend reports devices. */
  devices: Signal<MachineDevice[]>;
  /** Whether the CD/DVD indicator is interactive — index.ts flips this true
   *  once the booted backend exposes removable-media control. While false the
   *  cdrom glyph is a passive presence indicator. */
  canControlCd: Signal<boolean>;
  /** Host-confirmed removable-media state. */
  cdMediaInserted: Signal<boolean>;
  /** True while an insert/eject request is awaiting backend completion. */
  cdMediaBusy: Signal<boolean>;
  /** Set true by index.ts when the booted backend exposes a debug monitor
   *  (VmHandle.monitor — QEMU always does) — reveals the Debug Console
   *  toolbar button. */
  hasMonitor: Signal<boolean>;
  /** Completed monitor scrollback lines — index.ts drives this from the
   *  monitor channel via the pure monitor-text parser. */
  monitorLines: Signal<string[]>;
  /** The current unterminated monitor line (the readline "(qemu) " prompt /
   *  mid-echo input). Rendered as the live bottom line of the console. */
  monitorPartial: Signal<string>;
  /** Flash the status-bar LED for an activity key (VirtualBox-style). Wired
   *  by index.ts from the backend's `onActivity` channel. When `id` is set,
   *  only the matching device glyph flashes; otherwise every glyph of that
   *  kind flashes (single-device backends). */
  noteActivity: (key: DeviceActivityKey) => void;
  /** Retained host container. Backends compose their Canvas or TerminalSurface
   *  into this without exposing a native node to app code. */
  screenHost: Box;
}

export interface VmViewOpts {
  onPause: () => void;
  onReset: () => void;
  onInsertCd: () => void | Promise<void>;
  onEjectCd: () => void | Promise<void>;
  /** Fetch a mirrored tools disc (js/apps/machines/tools-discs.ts) and
   *  hot-insert it — index.ts runs ensurePackageBlob(pkgId) → insertCd. */
  onInsertToolsDisc: (pkgId: string) => void | Promise<void>;
  onPowerOff: () => void;
  /** A line the user entered in the Debug Console — index.ts writes it to the
   *  backend's monitor channel (with a trailing newline). */
  onMonitorCommand: (cmd: string) => void;
}

function vmToolBtn(icon: string, tip: string, onClick: () => void): Button {
  return new Button()
    .minW(0)
    .padX(10)
    .hover((s) => s.bg(rAccent(0.12)))
    .active((s) => s.bg(rAccent(0.2)))
    .tooltip(tip)
    .child(new Icon(icon))
    .onClick(onClick);
}

// Glyph + default tooltip per device kind. v86/qemu emit hdd/cdrom/network/audio;
// usb/floppy stay mapped so a future backend reporting them still renders.
const DEVICE_GLYPH: Record<MachineDeviceKind, string> = {
  hdd: "hdd",
  cdrom: "cd",
  network: "globe",
  usb: "cpu",
  audio: "speaker",
  floppy: "save",
};
const DEVICE_TIP: Record<MachineDeviceKind, string> = {
  hdd: "Hard Disk",
  cdrom: "CD/DVD",
  network: "Network Adapter",
  usb: "USB",
  audio: "Audio",
  floppy: "Floppy",
};

function vmView(chrome: WindowChrome, opts: VmViewOpts): VmViewHandle {
  const statusText = signal("");
  const devices = signal<MachineDevice[]>([]);
  const canControlCd = signal(false);
  const cdMediaInserted = signal(false);
  const cdMediaBusy = signal(false);
  const hasMonitor = signal(false);
  const monitorLines = signal<string[]>([]);
  const monitorPartial = signal("");
  const monitorOpen = signal(false);
  // Per-device generation counters — bumping one flashes the matching
  // indicator. Keyed by `${kind}:${id ?? ""}` so dual-HDD guests (root vs
  // yorevfs) don't cross-flash. A pulse with no id bumps the bare `${kind}:`
  // key, which every glyph of that kind also watches (kind-wide flash).
  const activityGen = signal<Record<string, number>>({});
  function noteActivity(key: DeviceActivityKey): void {
    const k = activityGenKey(key.kind, key.id);
    const cur = activityGen.get();
    activityGen.set({ ...cur, [k]: (cur[k] ?? 0) + 1 });
  }
  function armActivityFlash(dev: MachineDevice, icon: Icon): void {
    // Watch this device's key, and the bare kind key so pulse(kind) with no
    // id still flashes every glyph of that kind. IMPORTANT: do not read
    // activityGen outside this effect — a read during bindWidget's render
    // would subscribe the whole cluster to every pulse and skip the flash.
    const specific = activityGenKey(dev.kind, dev.id);
    const bare = activityGenKey(dev.kind);
    let lastSpecific: number | null = null;
    let lastBare: number | null = null;
    const brightness = signal(1);
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    icon.motion(["brightness"], 220, "ease-out").bindBrightness(brightness);
    icon.own(() => {
      if (settleTimer !== null) clearTimeout(settleTimer);
    });
    icon.own(
      effect(() => {
        const gen = activityGen.get();
        const nSpec = gen[specific] ?? 0;
        const nBare = gen[bare] ?? 0;
        const specBump = lastSpecific !== null && nSpec !== lastSpecific;
        const bareBump = lastBare !== null && nBare !== lastBare;
        lastSpecific = nSpec;
        lastBare = nBare;
        if (!specBump && !bareBump) return;
        brightness.set(1.8);
        if (settleTimer !== null) clearTimeout(settleTimer);
        settleTimer = setTimeout(() => brightness.set(1), 0);
      }),
    );
  }

  // The Debug Console button appears when the backend exposes a monitor
  // (QEMU always does); it flips the console panel open/closed.
  const debugBtn = vmToolBtn("terminal", "Debug Console", () => monitorOpen.set(!monitorOpen.get()))
    .bindVisible(hasMonitor)
    .selected(monitorOpen, (s) => s.bg(rAccent(0.2)));

  const toolbar = new Toolbar();
  toolbar.children([
    vmToolBtn("pause", "Pause", opts.onPause),
    vmToolBtn("reload", "Reset", opts.onReset),
    vmToolBtn("power", "Power Off", opts.onPowerOff),
    new Spacer(),
    debugBtn,
  ]);

  // The guest screen (backends/screen.ts's centered letterbox wrapper) is
  // absolute-positioned, so this host stays `relative` and clipped.
  const screenHostBox = new Box()
    .flex("1 1 auto")
    .minH(0)
    .minW(0)
    .relative()
    .bg(rHex("#000"))
    .clip();

  // ── Debug Console (the QEMU human monitor) ────────────────────────────────
  // Scrollback is ONE preformatted bound Box (white-space: pre, bindText over
  // the joined lines) rather than a widget-per-line each() — the monitor
  // echoes every typed character, so per-line widgets would churn on every
  // keystroke. The live partial (the "(qemu) " prompt) is a second bound Box
  // below it, and an effect keeps it scrolled into view as output grows.
  const scrollbackText = computed(() => monitorLines.get().join("\n"));
  // Fixed light-on-dark colors, NOT theme tokens: the console is a
  // terminal-styled surface on a hard-coded dark background (same precedent as
  // the guest screen host's `#000` above), and tokens like fg()/accent() invert
  // in the light theme — dark text on the dark panel, unreadable (bug fixed
  // once already; don't "fix" these back to tokens).
  const CONSOLE_TEXT = rHex("#c8c8c8"); // scrollback: fixed light grey
  const CONSOLE_PROMPT = rHex("#8fd48f"); // live prompt + input chevron: terminal green
  const scrollback = new Box().pre().color(CONSOLE_TEXT).bindText(scrollbackText);
  const partialLine = new Box().pre().color(CONSOLE_PROMPT).bindText(monitorPartial);
  const consoleScroll = new Box()
    .flex("1 1 auto")
    .minH(0)
    .scroll()
    .flexCol()
    .codeFont()
    .size(12)
    .lineHeight(1.35)
    .p(8)
    .bg(rHex("#0a0a0a"))
    .children([scrollback, partialLine]);
  // Stick to the live partial line as new output/echo arrives. Effects run
  // once while the view is still detached, so renderer commands must wait
  // until the retained line has mounted.
  effect(() => {
    scrollbackText.get();
    monitorPartial.get();
    if (partialLine.lifecycle === "mounted") partialLine.scrollIntoView();
  });

  const monitorInput = new Input()
    .placeholder("monitor command (e.g. info status) — Enter to run")
    .codeFont()
    .size(12)
    .grow();
  const runCommand = (): void => {
    const cmd = monitorInput.getValue();
    if (!cmd.trim()) return;
    opts.onMonitorCommand(cmd);
    monitorInput.clear();
  };
  monitorInput.onEnter(runCommand);
  const inputRow = new Box()
    .flexRow()
    .items("center")
    .gap(6)
    .p(6)
    .borderTop(rForeground(0.15))
    .bg(rWindow())
    .children([
      new Icon("chevron-right")
        .w(14)
        .h(14)
        .color(rRgb(143, 212, 143)),
      monitorInput,
    ]);

  const consolePanel = new Box()
    .flexCol()
    .minH(0)
    .bg(rHex("#0a0a0a"))
    .children([consoleScroll, inputRow]);

  // Screen on top, console below — a resizable, collapsible vertical split
  // (the standing "adjacent panes must be a resizable SplitView" rule). The
  // console pane (B) is hidden until the Debug Console toggle opens it.
  const stage = new SplitView(screenHostBox, consolePanel, {
    axis: "y",
    mode: "px",
    fixedPane: "b",
    defaultPx: 200,
    min: 80,
    max: 600,
    persistKey: "machines.debug-console-h",
  })
    // Fill the window between toolbar and status bar — the SplitView doesn't
    // self-grow, so without this it collapses to content height (0 for the
    // absolute-positioned guest screen) and the canvas renders zero-size /
    // "hidden". Mirrors the flex the old bare screen host carried, and every
    // other SplitView caller (filer/mail/…).
    .grow()
    .minH(0)
    .bindShowB(monitorOpen);

  // A single passive indicator glyph (hard disk, network, …). Flashes when
  // the backend pulses activity for this kind.
  function indicator(dev: MachineDevice): Span {
    const icon = new Icon(DEVICE_GLYPH[dev.kind]).w(14).h(14);
    armActivityFlash(dev, icon);
    return new Span()
      .inlineFlex()
      .items("center")
      .color(rForeground(0.45))
      .tooltip(dev.label ?? DEVICE_TIP[dev.kind])
      .child(icon);
  }

  // The CD/DVD indicator when the backend can hot-swap media: a clickable glyph
  // that opens Insert CD Image and, once occupied, Eject.
  function cdControl(dev: MachineDevice, inserted: boolean, busy: boolean): Span {
    const openCdMenu = (e: PressSample): void => {
      openMenu({
        x: e.bounds.left,
        y: e.bounds.top,
        items: [
          {
            label: "Insert CD Image…",
            icon: new Icon("cd"),
            disabled: busy,
            action: opts.onInsertCd,
          },
          // The mirrored upstream tools ISOs (VirtIO, SPICE, VMware Tools) —
          // a Windows guest installs drivers/agents from these. Downloaded on
          // first pick, then hot-inserted (#641).
          ...TOOLS_DISCS.map((d) => ({
            label: d.label,
            icon: new Icon("download"),
            disabled: busy,
            action: () => opts.onInsertToolsDisc(d.pkgId),
          })),
          ...(inserted
            ? [
                {
                  label: "Eject",
                  icon: new Icon("eject"),
                  disabled: busy,
                  action: opts.onEjectCd,
                },
              ]
            : []),
        ],
      });
    };
    const icon = new Icon(DEVICE_GLYPH[dev.kind]).w(14).h(14);
    armActivityFlash(dev, icon);
    const state = busy ? "working" : inserted ? "media inserted" : "empty";
    return new Span()
      .inlineFlex()
      .items("center")
      .color(inserted ? rAccent(0.9) : rForeground(0.55))
      .cursor("pointer")
      .hover((s) => s.color(rAccent(1)))
      .tooltip(`${dev.label ?? DEVICE_TIP[dev.kind]} — ${state}`)
      .child(icon)
      .onClick(openCdMenu);
  }

  // Right-aligned device cluster, rebuilt when the device list or CD
  // controllability changes (both are set once, just after boot).
  const deviceCluster = bindRetained(() => {
    const list = devices.get();
    const canCd = canControlCd.get();
    const inserted = cdMediaInserted.get();
    const busy = cdMediaBusy.get();
    const row = new Box().flexRow().items("center").gap(8);
    if (list.length) row.borderLeft(rAccent(0.3)).padL(10).mL(4);
    row.children(
      list.map((dev) =>
        dev.kind === "cdrom" && canCd ? cdControl(dev, inserted, busy) : indicator(dev),
      ),
    );
    return row;
  }).flexNone();

  const statusLabel = new Label().selectable().bindText(statusText);
  const status = new StatusBar().child(statusLabel).child(new Spacer()).child(deviceCluster);

  const root = new Window(chrome).fill().minH(0);
  root.children([toolbar, stage, status]);

  return {
    root,
    statusText,
    devices,
    canControlCd,
    cdMediaInserted,
    cdMediaBusy,
    hasMonitor,
    monitorLines,
    monitorPartial,
    noteActivity,
    screenHost: screenHostBox,
  };
}

export function buildVmView(chrome: WindowChrome, opts: VmViewOpts): VmViewHandle {
  return mountView(chrome, () => vmView(chrome, opts));
}
