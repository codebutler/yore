// view.ts — the Machines manager window: VirtualBox-style toolbar + sidebar
// VM list + details pane. Pure toolkit UI; dom-host.js owns booting VMs,
// persistence, and the catalog. State the view reacts to is exposed as
// signals dom-host.js writes into directly (vms/selectedId/runningIds) —
// same shape as filer's view-owned signals. The four toolbar actions and
// row-select are wired via `opts` callbacks (built by dom-host.js before
// calling this, exactly like buildFilerView's onTreeSelect/onTreeToggle).

import {
  Box,
  Icon,
  Button,
  Checkbox,
  Input,
  StatusBar,
  EmptyState,
  Command,
  ListDetail,
  type Widget,
  foregroundColor as fg,
  successColor as success,
  windowColor as bgWindow,
  rgbColor as rgb,
  autoLength,
  fr,
  each,
  Style,
  Text,
  Frame,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, type Signal, type ReadSignal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView } from "../../sdk/gui/view.ts";
import { backendLabel } from "./backends/registry.ts";
import { fmtMem, bootSource, mergeVmConfig } from "./store.ts";
import type { VmNetInfo } from "./net-info.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { propertyAt } from "../../sdk/std/record.ts";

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

export type MachinesViewHandle = MountedView<MachinesViewControls>;

interface MachinesViewControls {
  root: Window;
  vms: Signal<VmRow[]>;
  selectedId: Signal<string | null>;
  runningIds: Signal<Set<string>>;
  statusText: Signal<string>;
  /** Per-running-VM network info (learned IPv6 / guest URL / reach policy),
   *  keyed by vm id — index.ts maintains it while VMs run (plan L9). */
  netInfo: Signal<Record<string, VmNetInfo>>;
}

export interface MachinesViewOpts {
  onNew: () => unknown;
  onSettings: () => unknown;
  onStart: () => unknown;
  onPowerOff: () => unknown;
  onRemove: () => unknown;
  onImages: () => unknown;
  onSelect: (id: string) => unknown;
  /** "Reachable from network" toggle for a running VM (reach policy, L8). */
  onReachToggle: (vmId: string, reachable: boolean) => void;
  /** Commit the port-allowlist text (empty = all ports while reachable). */
  onReachPorts: (vmId: string, text: string) => void;
}

function detailSection(icon: string, title: string, rows: [string, string][]): Frame {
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
    rowsBox.child(new Text(k).style("inline").opacity(0.7).nowrap());
    rowsBox.child(new Text(v).style("inline").minW(0).wordBreak("break-word"));
  }
  return new Frame().look("panel").section(icon, title).child(rowsBox);
}

function machinesView(window: Window, opts: MachinesViewOpts): MachinesViewControls {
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

  // The manager's toolbar slot: icon over label, the commands' own labels.
  // Start/Power Off/Remove are NEVER disabled by selection state — matching
  // the classic: bootVm/powerOffSelected/removeSelected just no-op silently
  // on an invalid id/state. (Settings is the exception: it was born disabled
  // in the classic template and enables per-selection.)
  const managerCommands: Array<
    [string, string, string, string, () => unknown, ReadSignal<boolean>?]
  > = [
    ["machines.new", "New", "plus", "New machine", opts.onNew],
    [
      "machines.settings",
      "Settings",
      "toolcase",
      "Machine settings",
      opts.onSettings,
      computed(() => !settingsDisabled.get()),
    ],
    ["machines.start", "Start", "play", "Start", opts.onStart],
    ["machines.power-off", "Power Off", "power", "Power off", opts.onPowerOff],
    ["machines.remove", "Remove", "trash", "Remove machine", opts.onRemove],
    // Downloaded OS disk images (the machines image store, #605) — list +
    // remove. A store concern, not a per-VM one, so it's never disabled.
    ["machines.images", "Images", "hdd", "Downloaded disk images", opts.onImages],
  ];
  for (const [id, label, icon, tip, run, enabled] of managerCommands) {
    const command = new Command(id, label)
      .icon(icon)
      .group("Machines")
      .tooltip(tip)
      .onRun(() => {
        return run();
      });
    if (enabled) command.bindEnabled(enabled);
    window.addCommand(command);
  }
  window.titleCommands(["machines.images"]);
  window.toolbar(
    [
      "machines.new",
      "machines.settings",
      "machines.start",
      "machines.power-off",
      "machines.remove",
      "machines.images",
    ],
    { id: "main", labels: "icons-and-text" },
  );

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
      .child(
        new Text("")
          .style("inline")
          .bindText(computed(() => (isRunning.get() ? "Running" : "Powered Off"))),
      )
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
      .hover(new Style().background(fg(0.05)))
      .bindSelected(isSelected)
      .selectedSolid()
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
          .child(new Text(vm.name).style("inline").weight(700).ellipsis())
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
  const sidebar = new Box().relative().scroll().thinScrollbar().background(fg(0.03));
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
  function netSection(vmId: string, net: VmNetInfo): Frame {
    const rows: [string, Widget][] = [];
    rows.push([
      "IPv6 Address",
      net.ip6
        ? new Text(net.ip6).style("inline").selectable().minW(0).wordBreak("break-all")
        : new Text("learning…").style("inline").opacity(0.6).italic(),
    ]);
    if (net.ip4) {
      rows.push([
        "IPv4 Address",
        new Text(net.ip4).style("inline").selectable().minW(0).wordBreak("break-all"),
      ]);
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
      urlRow
        .child(new Text(url).style("inline").selectable().grow().minW(0).wordBreak("break-all"))
        .child(copyBtn);
    } else {
      urlRow.child(new Text("—").style("inline").opacity(0.6));
    }
    rows.push(["Guest URL", urlRow]);
    rows.push([
      "Reachable from network",
      new Checkbox()
        .m(0)
        .checked(net.reachable)
        .tooltip("Allow guests on other pcs to open connections to this VM")
        .onChange((on: boolean) => {
          opts.onReachToggle(vmId, on);
        }),
    ]);
    const portsInput = new Input()
      .value(net.portsText)
      .placeholder("all ports")
      .size(13)
      .grow()
      .minW(0)
      .tooltip("Comma/space-separated TCP/UDP ports; empty = all ports");
    portsInput.enabled(net.reachable);
    const commitPorts = () => {
      opts.onReachPorts(vmId, portsInput.getValue());
    };
    portsInput.onEnter(commitPorts).onBlur(commitPorts);
    rows.push(["Allowed ports", portsInput]);

    const rowsBox = new Box()
      .gridTracks([autoLength(), fr(1)])
      .gaps(4, 10)
      .padX(10)
      .padY(6)
      .items("center");
    for (const [k, w] of rows) {
      rowsBox.child(new Text(k).style("inline").opacity(0.7).nowrap());
      rowsBox.child(w);
    }
    return new Frame()
      .look("panel")
      .gap(0)
      .padX(0)
      .padY(0)
      .border(fg(0.15))
      .rounded(3)
      .clip()
      .background(bgWindow())
      .headerBand([new Icon("globe").w(16).h(16), new Text("Network").style("inline")])
      .child(rowsBox);
  }

  const detailEmpty = new EmptyState("Select a machine to see its details.", {
    overlay: true,
  }).bindVisible(computed(() => !selectedVm.get()));

  const previewLabel = new Text()
    .flexNone()
    .w(168)
    .h(126)
    .flexRow()
    .items("center")
    .justify("center")
    .align("center")
    .p(6)
    // Deliberate non-theme hex: a hardware "monitor" bezel/screen look (dark
    // glass + light phosphor text), not UI window — do not tokenize.
    .linearGradient(160, [{ color: rgb(42, 42, 42) }, { color: rgb(5, 5, 5) }])
    .border(fg(0.3))
    .rounded(4)
    .foreground(rgb(232, 232, 232))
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
    .child(new Text("Preview").style("inline"));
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
    const engine = backendLabel(sel.backendId);
    const systemRows: [string, string][] =
      sel.backendId === "minivmac"
        ? [
            ["Machine", "Macintosh Plus"],
            ["Display", "512×342 · 1-bit"],
            ["Backend", engine],
          ]
        : [
            ["Base Memory", fmtMem(c.memory_size)],
            ...(c.vga_memory_size
              ? [["Video Memory", fmtMem(c.vga_memory_size)] satisfies [string, string]]
              : []),
            ["Boot Source", bootSource(c)],
            ["Backend", engine],
          ];
    box.child(detailSection("cpu", "System", systemRows));
    const net = propertyAt(netInfo.get(), sel.id);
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
  // 200` reproduces the classic's exact initial width.
  const main = new ListDetail(sidebar, details, {
    persistKey: "machines.sidebar.w",
    defaultPx: 200,
    min: 150,
    max: 400,
  });

  const statusLabel = new Text().selectable().bindText(statusText);
  const status = new StatusBar().child(statusLabel);

  const root = window;
  root.fill().minH(0).children([main, status]);

  return { root, vms, selectedId, runningIds, statusText, netInfo };
}

export function buildMachinesView(window: Window, opts: MachinesViewOpts): MachinesViewHandle {
  return mountView(window, () => machinesView(window, opts));
}
