// vm-view.ts — the per-running-VM window: a bare icon toolbar (pause/reset/
// power off), the guest screen host, and a status bar. The guest's actual
// display (a <canvas> the backend mounts — SDL/v86/minivmac paint directly
// into it) is genuinely DOM-owning machinery, so this view only builds the
// HOST box and hands its raw element out via `hostEl` for screen-host.ts to
// hand to `backend.boot(host, profile, savedState)`, same escape-hatch
// pattern as Filer's folder-view adoption.
//
// The three toolbar buttons are ICON-ONLY, direct children of `<cb-toolbar>`
// with no app-specific class (the classic `.vm-toolbar` rule carries no
// declarations beyond the adopted cb-toolbar/base.css chrome) — so `Button`'s
// defaults plus the adopted `cb-toolbar > button` sheet already reproduce the
// classic face; only `minW(0)`/`padX(10)`/the hover-active tint need restating
// (see the manager view.ts comment for the same base-sheet derivation).

import {
  Window,
  Box,
  Icon,
  Button,
  StatusBar,
  Label,
  Toolbar,
  signal,
  accent,
  type Signal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";

export interface VmViewHandle {
  root: Window;
  statusText: Signal<string>;
  /** Toolbar "Insert Guest Tools CD" button visibility — index.ts flips this to
   *  true once the booted backend exposes removable-media control (v86). Hidden
   *  by default so backends without an optical drive (Mini vMac) never show it. */
  canInsertCd: Signal<boolean>;
  /** Opaque host element (see `Widget.hostEl`) — dom-host.js mounts the
   *  backend's guest screen (a `<canvas>` etc.) into this. Never read/cast
   *  in .ts app code — pass straight through to dom-host.js. */
  screenHost: unknown;
}

export interface VmViewOpts {
  onPause: () => void;
  onReset: () => void;
  onInsertCd: () => void;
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

export function buildVmView(chrome: WindowChrome, opts: VmViewOpts): VmViewHandle {
  const statusText = signal("");
  const canInsertCd = signal(false);

  const toolbar = new Toolbar();
  toolbar.children([
    vmToolBtn("pause", "Pause", opts.onPause),
    vmToolBtn("reload", "Reset", opts.onReset),
    // Removable media — only shown for backends that support it (see canInsertCd).
    vmToolBtn("cd", "Insert Guest Tools CD", opts.onInsertCd).bindVisible(canInsertCd),
    vmToolBtn("power", "Power Off", opts.onPowerOff),
  ]);

  // The guest screen (backends/screen.js's centered letterbox wrapper) is
  // absolute-positioned, so this host stays `relative` and clipped.
  const screenHostBox = new Box().flex("1 1 auto").minH(0).minW(0).relative().bg("#000").clip();
  let screenHost: unknown = null;
  screenHostBox.hostEl((el) => {
    screenHost = el;
  });

  const statusLabel = new Label().cls("cb-selectable").bindText(statusText);
  const status = new StatusBar().child(statusLabel);

  const root = new Window(chrome).fill().minH(0);
  root.children([toolbar, screenHostBox, status]);

  return { root, statusText, canInsertCd, screenHost };
}
