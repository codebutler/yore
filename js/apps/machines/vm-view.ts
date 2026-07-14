// vm-view.ts — the per-running-VM window: a bare icon toolbar (pause/reset/
// power off), the guest screen host, and a status bar. The guest's actual
// display (a <canvas> the backend mounts — SDL/v86/minivmac paint directly
// into it) is genuinely DOM-owning machinery, so this view only builds the
// HOST box and hands its raw element out via `hostEl` for screen-host.ts to
// hand to `backend.boot(host, profile, savedState)`, same escape-hatch
// pattern as Filer's folder-view adoption.
//
// The toolbar buttons are ICON-ONLY, direct children of `<cb-toolbar>` with no
// app-specific class (the classic `.vm-toolbar` rule carries no declarations
// beyond the adopted cb-toolbar/base.css chrome) — so `Button`'s defaults plus
// the adopted `cb-toolbar > button` sheet already reproduce the classic face;
// only `minW(0)`/`padX(10)`/the hover-active tint need restating (see the
// manager view.ts comment for the same base-sheet derivation).
//
// The status bar mirrors VirtualBox: the status text sits on the LEFT and a
// right-aligned cluster of small device indicators (hard disk, CD/DVD,
// network …) shows the guest's virtual hardware at a glance. The cluster is
// driven by the backend's `devices` list (set on the `devices` signal after
// boot); the CD/DVD indicator is clickable — it opens Insert Guest Tools CD /
// Eject when the backend supports removable media (`canControlCd`).

import {
  Window,
  Box,
  Span,
  Icon,
  Button,
  StatusBar,
  Spacer,
  Label,
  Toolbar,
  bindWidget,
  signal,
  accent,
  fg,
  type ClickInfo,
  type Signal,
  type Widget,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { openMenu } from "../../menu.js";

/** One piece of the guest's virtual hardware (mirrors backend-types.js's
 *  MachineDevice) — rendered as a small VirtualBox-style status-bar glyph. */
export type MachineDeviceKind = "hdd" | "cdrom" | "network" | "usb" | "audio" | "floppy";
export interface MachineDevice {
  kind: MachineDeviceKind;
  label?: string;
}

export interface VmViewHandle {
  root: Window;
  statusText: Signal<string>;
  /** The guest's virtual hardware — index.ts sets this from the booted
   *  backend's VmHandle.devices, and the status bar renders the indicator
   *  cluster from it. Empty until (and unless) a backend reports devices. */
  devices: Signal<MachineDevice[]>;
  /** Whether the CD/DVD indicator is interactive — index.ts flips this true
   *  once the booted backend exposes removable-media control (v86's insertCd/
   *  ejectCd). While false the cdrom glyph is a passive presence indicator. */
  canControlCd: Signal<boolean>;
  /** Opaque host element (see `Widget.hostEl`) — dom-host.js mounts the
   *  backend's guest screen (a `<canvas>` etc.) into this. Never read/cast
   *  in .ts app code — pass straight through to dom-host.js. */
  screenHost: unknown;
}

export interface VmViewOpts {
  onPause: () => void;
  onReset: () => void;
  onInsertCd: () => void;
  onEjectCd: () => void;
  onPowerOff: () => void;
}

function vmToolBtn(icon: string, tip: string, onClick: () => void): Button {
  return new Button()
    .minW(0)
    .padX(10)
    .hover((s) => s.bg(accent(0.12)))
    .active((s) => s.bg(accent(0.2)))
    .tooltip(tip)
    .child(new Icon(icon))
    .onClick(onClick);
}

// Glyph + default tooltip per device kind. Only hdd/cdrom/network are emitted
// by today's backends; the rest map to sensible registered glyphs so a future
// backend reporting them still renders something meaningful.
const DEVICE_GLYPH: Record<MachineDeviceKind, string> = {
  hdd: "hdd",
  cdrom: "cd",
  network: "globe",
  usb: "cpu",
  audio: "monitor",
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

export function buildVmView(chrome: WindowChrome, opts: VmViewOpts): VmViewHandle {
  const statusText = signal("");
  const devices = signal<MachineDevice[]>([]);
  const canControlCd = signal(false);

  const toolbar = new Toolbar();
  toolbar.children([
    vmToolBtn("pause", "Pause", opts.onPause),
    vmToolBtn("reload", "Reset", opts.onReset),
    vmToolBtn("power", "Power Off", opts.onPowerOff),
  ]);

  // The guest screen (backends/screen.js's centered letterbox wrapper) is
  // absolute-positioned, so this host stays `relative` and clipped.
  const screenHostBox = new Box().flex("1 1 auto").minH(0).minW(0).relative().bg("#000").clip();
  let screenHost: unknown = null;
  screenHostBox.hostEl((el) => {
    screenHost = el;
  });

  // A single passive indicator glyph (hard disk, network, …).
  function indicator(dev: MachineDevice): Widget {
    return new Span()
      .inlineFlex()
      .items("center")
      .color(fg(0.45))
      .tooltip(dev.label ?? DEVICE_TIP[dev.kind])
      .child(new Icon(DEVICE_GLYPH[dev.kind]).w(14).h(14));
  }

  // The CD/DVD indicator when the backend can hot-swap media: a clickable glyph
  // that opens Insert Guest Tools CD / Eject (VirtualBox's optical-drive menu).
  function cdControl(dev: MachineDevice): Widget {
    const openCdMenu = (e: ClickInfo): void => {
      openMenu({
        x: e.left,
        y: e.top,
        items: [
          { label: "Insert Guest Tools CD…", icon: "px-cd", action: opts.onInsertCd },
          { label: "Eject", icon: "px-eject", action: opts.onEjectCd },
        ],
      });
    };
    return new Span()
      .inlineFlex()
      .items("center")
      .color(fg(0.55))
      .cursor("pointer")
      .hover((s) => s.color(accent(1)))
      .tooltip(`${dev.label ?? DEVICE_TIP[dev.kind]} — insert Guest Tools or eject`)
      .child(new Icon(DEVICE_GLYPH[dev.kind]).w(14).h(14))
      .onClick(openCdMenu);
  }

  // Right-aligned device cluster, rebuilt when the device list or CD
  // controllability changes (both are set once, just after boot).
  const deviceCluster = bindWidget(() => {
    const list = devices.get();
    const canCd = canControlCd.get();
    const row = new Box().flexRow().items("center").gap(8);
    if (list.length) row.borderLeft(accent(0.3)).padL(10).mL(4);
    row.children(
      list.map((dev) => (dev.kind === "cdrom" && canCd ? cdControl(dev) : indicator(dev))),
    );
    return row;
  }).flexNone();

  const statusLabel = new Label().cls("cb-selectable").bindText(statusText);
  const status = new StatusBar().child(statusLabel).child(new Spacer()).child(deviceCluster);

  const root = new Window(chrome).fill().minH(0);
  root.children([toolbar, screenHostBox, status]);

  return { root, statusText, devices, canControlCd, screenHost };
}
