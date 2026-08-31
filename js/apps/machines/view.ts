// view.ts — the Machines manager window: VirtualBox-style toolbar + sidebar
// VM list + details pane. Pure toolkit UI; dom-host.js owns booting VMs,
// persistence, and the catalog. State the view reacts to is exposed as
// signals dom-host.js writes into directly (vms/selectedId/runningIds) —
// same shape as filer's view-owned signals. The four toolbar actions and
// row-select are wired via `opts` callbacks (built by dom-host.js before
// calling this, exactly like buildFilerView's onTreeSelect/onTreeToggle).

import {
  RLabeledToolButton as LabeledToolButton,
  RWindow as Window,
  RBox as Box,
  RSpan as Span,
  RIcon as Icon,
  RButton as Button,
  RCheckbox as Checkbox,
  RInput as Input,
  RStatusBar as StatusBar,
  RLabel as Label,
  REmptyState as EmptyState,
  RToolbar as Toolbar,
  RListDetail as ListDetail,
  RPanel as Panel,
  type RWidget as Widget,
  rForeground as fg,
  rSuccess as success,
  rWindow as bgWindow,
  rRgb as rgb,
  autoLength,
  fr,
  retainedEach as each,
  bindRetained as bindWidget,
} from "../../../sdk/gui/toolkit.ts";
import { signal, computed, type Signal, type ReadSignal } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { mountView } from "../../../sdk/gui/view.ts";
import { BACKEND_LABELS } from "./backends/registry.ts";
import { fmtMem, bootSource, mergeVmConfig } from "./store.ts";
import type { VmNetInfo } from "./net-info.ts";

// Catalog `icon` fields carry the full "px-foo" class (as stored in the
// backend catalogs); the Icon widget's constructor prepends "px-" itself,
// so strip it before handing the value in — matches the classic manager.js
// `vm.icon || "px-monitor"` fallback (bare "monitor" here).
function bareIcon(cls: string | undefined): string {
  return (cls || "px-monitor").replace(/^px-/, "");
}

export interface Profile {
  id: string;
  name: string;
  description: string;
  icon: string;
  config: Record<string, unknown>;
}

export interface VmRow {
  id: string;
  name: string;
  backendId: string;
  profileId: string;
  createdAt: number;
  lastBootedAt: number | null;
  overrides?: Record<string, unknown>;
  profile?: Profile;
  icon?: string;
}

export interface MachinesViewHandle {
  root: Window;
  vms: Signal<VmRow[]>;
  selectedId: Signal<string | null>;
  runningIds: Signal<Set<string>>;
  statusText: Signal<string>;
  /** Per-running-VM network info (learned IPv6 / guest URL / reach policy),
   *  keyed by vm id — index.ts maintains it while VMs run (plan L9). */
  netInfo: Signal<Record<string, VmNetInfo>>;
  dispose(): void;
}

export interface MachinesViewOpts {
  onNew: () => void;
  onSettings: () => void;
  onStart: () => void;
  onPowerOff: () => void;
  onRemove: () => void;
  onImages: () => void;
  onSelect: (id: string) => void;
  /** "Reachable from network" toggle for a running VM (reach policy, L8). */
  onReachToggle: (vmId: string, reachable: boolean) => void;
  /** Commit the port-allowlist text (empty = all ports while reachable). */
  onReachPorts: (vmId: string, text: string) => void;
}

// The toolbar's icon-over-label face. Recipe (see the machines port's
// commit for the base.css/`.tb-btn` specificity derivation): `Button`'s
// defaults already give font/bg/color/border/rounded/cursor; only the
// structural + hover/press + spacing properties that the classic `.tb-btn`
// class actually overrode need restating here.
// LabeledToolButton is the shared vertical icon-over-label face (archiver's
// strip is the co-owner) — the old hand-roll's bordered Button base / 20px
// icon / 0.82em label normalized onto the widget defaults (#420).
function toolbarBtn(opts: {
  icon: string;
  label: string;
  tip: string;
  onClick: () => void;
  disabled?: ReadSignal<boolean>;
}): Button {
  const b = new LabeledToolButton(opts.icon, opts.label)
    .flexNone()
    .tooltip(opts.tip)
    .onClick(opts.onClick);
  if (opts.disabled) b.bindDisabled(opts.disabled);
  return b;
}

function detailSection(icon: string, title: string, rows: [string, string][]): Panel {
  // Each label/value pair are TWO separate grid children (matching the
  // classic's flat <dl><dt/dd>×N children) so the grid's auto-placement
  // actually alternates them across the "auto 1fr" column tracks, one row
  // per pair — a single wrapper box per row would collapse to ONE cell.
  const rowsBox = new Box()
    .gridTracks([autoLength(), fr(1)])
    .gaps(2, 10)
    .padX(10)
    .padY(6);
  for (const [k, v] of rows) {
    rowsBox.child(new Span(k).opacity(0.7).nowrap());
    rowsBox.child(new Span(v).minW(0).wordBreak("break-word"));
  }
  // Panel + headerBand IS this section shape (the band's defaults were
  // extracted from this head). The overrides keep the classic detail-section
  // frame: fg border, rounded/clipped corners, window bg, and no outer
  // padding/gap — the band spans full width and the rows grid pads itself.
  return new Panel()
    .gap(0)
    .padX(0)
    .padY(0)
    .border(fg(0.15))
    .rounded(3)
    .clip()
    .bg(bgWindow())
    .headerBand([new Icon(icon).w(16).h(16), new Span(title)])
    .child(rowsBox);
}

function machinesView(
  chrome: WindowChrome,
  opts: MachinesViewOpts,
): Omit<MachinesViewHandle, "dispose"> {
  const vms = signal<VmRow[]>([]);
  const selectedId = signal<string | null>(null);
  const runningIds = signal<Set<string>>(new Set());
  const statusText = signal("No machines");
  const netInfo = signal<Record<string, VmNetInfo>>({});

  // Settings needs a powered-off selection: the dialog edits the boot-time
  // hardware config (and a rename mid-run would desync the running window's
  // label), so it disables for no-selection and for a running VM.
  const settingsDisabled = computed(() => {
    const id = selectedId.get();
    return !id || runningIds.get().has(id);
  });

  // Bare Toolbar — the strip layout (row, min-height, gap, padding, border,
  // tint, clip) all comes from the widget's yore-toolbar chrome.
  const toolbar = new Toolbar();
  toolbar.children([
    toolbarBtn({ icon: "plus", label: "New", tip: "New machine", onClick: opts.onNew }),
    toolbarBtn({
      icon: "toolcase",
      label: "Settings",
      tip: "Machine settings",
      onClick: opts.onSettings,
      disabled: settingsDisabled,
    }),
    // Start/Power Off/Remove are NEVER visually disabled by selection state —
    // matching the classic: bootVm/powerOffSelected/removeSelected just no-op
    // silently on an invalid id/state. (Settings is the exception: it was
    // born disabled in the classic template and now enables per-selection.)
    toolbarBtn({ icon: "play", label: "Start", tip: "Start", onClick: opts.onStart }),
    toolbarBtn({ icon: "power", label: "Power Off", tip: "Power off", onClick: opts.onPowerOff }),
    toolbarBtn({
      icon: "trash",
      label: "Remove",
      tip: "Remove machine",
      onClick: opts.onRemove,
    }),
    // Downloaded OS disk images (the machines image store, #605) — list +
    // remove. A store concern, not a per-VM one, so it's never disabled.
    toolbarBtn({
      icon: "hdd",
      label: "Images",
      tip: "Downloaded disk images",
      onClick: opts.onImages,
    }),
  ]);

  // ── Sidebar VM list ──
  const list = each<VmRow>(vms, (vm) => {
    const isSelected = computed(() => selectedId.get() === vm.id);
    const isRunning = computed(() => runningIds.get().has(vm.id));
    const stateRow = new Box()
      .flexRow()
      .gap(4)
      .size(13.6)
      .opacity(0.85)
      .child(
        new Icon("power")
          .w(13)
          .h(13)
          .bindName(computed(() => (isRunning.get() ? "play" : "power"))),
      )
      .child(new Span("").bindText(computed(() => (isRunning.get() ? "Running" : "Powered Off"))))
      .bindForeground(
        computed(() => {
          // Selected keeps its own light-on-accent tint (part of the solid
          // selection treatment); unselected uses the success token.
          if (isSelected.get()) return bgWindow();
          return isRunning.get() ? success() : fg();
        }),
      );
    return new Box()
      .flexRow()
      .gap(8)
      .items("center")
      .padX(10)
      .padY(7)
      .cursor("pointer")
      .borderBottom(fg(0.06), 1)
      .hover((s) => s.bg(fg(0.05)))
      .selectedSolid(isSelected)
      .child(
        new Box()
          .w(28)
          .flexNone()
          .child(new Icon(bareIcon(vm.icon)).w(24).h(24)),
      )
      .child(
        new Box()
          .flexCol()
          .grow()
          .minW(0)
          .child(new Span(vm.name).weight(700).ellipsis())
          .child(stateRow),
      )
      .onClick(() => opts.onSelect(vm.id));
  });

  const listEmpty = new EmptyState("No machines yet — click New.", { overlay: true }).bindVisible(
    computed(() => vms.get().length === 0),
  );

  // NORMALIZATION: the classic sidebar carried its own `borderRight(fg(0.18))`
  // separator; ListDetail's divider (resting fg(0.18), 1px) now draws that
  // exact same line between the panes, so the sidebar's own border is
  // dropped here to avoid doubling it — a convergence onto the canonical
  // widget, not a visual change (same color/thickness at rest).
  const sidebar = new Box().relative().scroll().thinScrollbar().bg(fg(0.03));
  sidebar.children([list, listEmpty]);

  // ── Details pane ──
  const selectedVm = computed(() => {
    const id = selectedId.get();
    return id ? (vms.get().find((v) => v.id === id) ?? null) : null;
  });
  const selectedRunning = computed(() => {
    const sel = selectedVm.get();
    return !!sel && runningIds.get().has(sel.id);
  });

  // Per-VM "Network" section (plan L9): learned guest IPv6, the copyable
  // guest URL, and the cross-pc reachability policy (toggle + port
  // allowlist, default off). Rendered only while the VM runs with a vnet
  // port (index.ts populates netInfo for exactly those). Same Panel frame as
  // detailSection, but with widget values (copy button / toggle / input).
  function netSection(vmId: string, net: VmNetInfo): Panel {
    const rows: [string, Widget][] = [];
    rows.push([
      "IPv6 Address",
      net.ip6
        ? new Span(net.ip6).selectable().minW(0).wordBreak("break-all")
        : new Span("learning…").opacity(0.6).italic(),
    ]);
    if (net.ip4) {
      rows.push(["IPv4 Address", new Span(net.ip4).selectable().minW(0).wordBreak("break-all")]);
    }
    const urlRow = new Box().flexRow().gap(8).items("start").minW(0);
    if (net.url) {
      const url = net.url;
      const copyBtn: Button = new Button()
        .text("Copy")
        .minW(0)
        .padY(1)
        .padX(8)
        .flexNone()
        .onClick(() => {
          copyBtn.writeClipboard(url);
          copyBtn.text("Copied!");
          setTimeout(() => copyBtn.text("Copy"), 1200);
        });
      urlRow.child(new Span(url).selectable().grow().minW(0).wordBreak("break-all")).child(copyBtn);
    } else {
      urlRow.child(new Span("—").opacity(0.6));
    }
    rows.push(["Guest URL", urlRow]);
    rows.push([
      "Reachable from network",
      new Checkbox()
        .m(0)
        .checked(net.reachable)
        .tooltip("Allow guests on other pcs to open connections to this VM")
        .onChange((on: boolean) => opts.onReachToggle(vmId, on)),
    ]);
    const portsInput = new Input()
      .value(net.portsText)
      .placeholder("all ports")
      .size(13)
      .grow()
      .minW(0)
      .tooltip("Comma/space-separated TCP/UDP ports; empty = all ports");
    portsInput.disabled(!net.reachable);
    const commitPorts = () => opts.onReachPorts(vmId, portsInput.getValue());
    portsInput.onEnter(commitPorts).onBlur(commitPorts);
    rows.push(["Allowed ports", portsInput]);

    const rowsBox = new Box()
      .gridTracks([autoLength(), fr(1)])
      .gaps(4, 10)
      .padX(10)
      .padY(6)
      .items("center");
    for (const [k, w] of rows) {
      rowsBox.child(new Span(k).opacity(0.7).nowrap());
      rowsBox.child(w);
    }
    return new Panel()
      .gap(0)
      .padX(0)
      .padY(0)
      .border(fg(0.15))
      .rounded(3)
      .clip()
      .bg(bgWindow())
      .headerBand([new Icon("globe").w(16).h(16), new Span("Network")])
      .child(rowsBox);
  }

  const detailEmpty = new EmptyState("Select a machine to see its details.", {
    overlay: true,
  }).bindVisible(computed(() => !selectedVm.get()));

  const previewLabel = new Label()
    .flexNone()
    .w(168)
    .h(126)
    .flexRow()
    .items("center")
    .justify("center")
    .align("center")
    .p(6)
    // Deliberate non-theme hex: a hardware "monitor" bezel/screen look (dark
    // glass + light phosphor text), not UI chrome — do not tokenize.
    .linearGradient(160, [{ color: rgb(42, 42, 42) }, { color: rgb(5, 5, 5) }])
    .border(fg(0.3))
    .rounded(4)
    .color(rgb(232, 232, 232))
    .weight(700)
    .uppercase()
    .letterSpacing(0.04)
    .clip()
    .bindText(computed(() => selectedVm.get()?.name ?? ""));
  const previewHead = new Box()
    .flexRow()
    .gap(6)
    .m(0)
    .mB(6)
    .size(15.2)
    .child(new Icon("monitor").w(16).h(16))
    .child(new Span("Preview"));
  const preview = new Box().flexNone();
  preview.children([previewHead, previewLabel]);

  // The two General/System sections rebuild as one reactive slot whenever
  // the selection or its running state changes (small, cheap DOM — 2
  // sections × 3 rows — matching the classic's innerHTML re-render on every
  // selection change). `bindWidget` is the toolkit's sanctioned "swap this
  // subtree" seam — app code never reaches into `.el` to clear children.
  const sections = bindWidget(() => {
    const box = new Box().flexCol().gap(10).minW(0);
    const sel = selectedVm.get();
    if (!sel) return box;
    const running = selectedRunning.get();
    const profile = sel.profile;
    // Effective config: the VM's Settings overrides merged over the profile
    // defaults, so the pane shows what the machine actually boots with.
    const c = mergeVmConfig(profile?.config ?? {}, sel.overrides) as {
      memory_size?: number;
      vga_memory_size?: number;
      fda?: unknown;
      cdrom?: unknown;
      hda?: unknown;
      bzimage?: unknown;
      multiboot?: unknown;
      filesystem?: unknown;
      state?: unknown;
    };
    box.child(
      detailSection("info-box", "General", [
        ["Name", sel.name],
        ["Operating System", profile ? profile.name : "Unknown"],
        ["State", running ? "Running" : "Powered Off"],
      ]),
    );
    const backendLabel = (BACKEND_LABELS as Record<string, string>)[sel.backendId] ?? sel.backendId;
    const systemRows: [string, string][] =
      sel.backendId === "minivmac"
        ? [
            ["Machine", "Macintosh Plus"],
            ["Display", "512×342 · 1-bit"],
            ["Backend", backendLabel],
          ]
        : [
            ["Base Memory", fmtMem(c.memory_size)],
            ["Video Memory", fmtMem(c.vga_memory_size)],
            ["Boot Source", bootSource(c)],
            ["Backend", backendLabel],
          ];
    box.child(detailSection("cpu", "System", systemRows));
    const net = netInfo.get()[sel.id];
    if (net) box.child(netSection(sel.id, net));
    return box;
  }).grow();

  const detailBody = new Box()
    .flexRow()
    .gap(10)
    .items("start")
    // bindVisible, not bindHidden: this Box sets its own inline
    // `display:flex` (flexRow above), which a bare `hidden` attribute
    // can't beat — see listEmpty's comment above.
    .bindVisible(computed(() => !!selectedVm.get()));
  detailBody.children([sections, preview]);

  const details = new Box().relative().scroll().p(10);
  details.children([detailEmpty, detailBody]);

  // Sidebar VM list ↔ detail pane, now a resizable ListDetail split
  // (replaces the classic fixed `flex("0 0 200px")` sidebar — the mandatory
  // retained toolkit widget for any list/detail pairing). px mode (NOT the
  // default ratio mode) matches the classic's behavior of a fixed-width rail
  // that doesn't grow/shrink proportionally with the window — only the
  // divider drag changes it now, and that width is persisted. `defaultPx:
  // 200` reproduces the classic's exact initial width; `detailBg: "none"`
  // keeps the detail pane transparent (the classic `details` box set no
  // background — ListDetail's own default is an accent(0.04) tint, which
  // would be a real visual change if left in).
  const main = new ListDetail(sidebar, details, {
    mode: "px",
    persistKey: "machines.sidebar.w",
    defaultPx: 200,
    min: 150,
    max: 400,
    detailBg: "none",
  })
    .grow()
    .minH(0);

  const statusLabel = new Label().selectable().bindText(statusText);
  const status = new StatusBar().child(statusLabel);

  const root = new Window(chrome).fill().minH(0);
  root.children([toolbar, main, status]);

  return { root, vms, selectedId, runningIds, statusText, netInfo };
}

export function buildMachinesView(
  chrome: WindowChrome,
  opts: MachinesViewOpts,
): MachinesViewHandle {
  return mountView(chrome, () => machinesView(chrome, opts));
}
