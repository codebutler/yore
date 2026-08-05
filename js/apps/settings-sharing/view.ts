// Sharing settings view, on the sdk/gui toolkit (DOM-free). Master
// enable/disable, computer name (visible to peers under /Network), the list of
// folders peers can browse + drop files into, the net-web "serve my site"
// switch, the shell-server "Allow remote shell (telnet)" switch, and the
// script-permissions table (issue #66). Writes flow through
// js/net-fs/identity.js; a hostname/folder save triggers a hello re-broadcast
// so connected peers pick up the change immediately.
//
// Redesigned around the toolkit's Panel/ListRow/Dot primitives: a header band
// with a live status LED + the master switch, a computer-name identity card,
// icon-led folder rows, service rows (web site / remote shell) with their own
// LEDs, and the permissions list — replacing the original flat column of
// checkboxes and blurbs.

import {
  Window,
  Box,
  Label,
  Widget,
  Span,
  Bold,
  FieldLabel,
  Button,
  GhostButton,
  Checkbox,
  Select,
  Input,
  Icon,
  Dot,
  Panel,
  EmptyState,
  signal,
  computed,
  each,
  accent,
  fg,
  success,
  type ReadSignal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import {
  getIdentity,
  setHostname,
  getSharedPaths,
  getSharingEnabled,
  setSharingEnabled,
} from "../../net-fs/identity.ts";
import { randomHostname } from "../../net-fs/hostnames.ts";
import { broadcastHello, isStarted } from "../../net-fs/lobby.ts";
import { invalidate as vfsInvalidate } from "../../vfs/index.ts";
import { pickPath } from "../../file-picker.ts";
import { getServingEnabledSync, setServingEnabled } from "../../net-web/config.ts";
import {
  getServingEnabledSync as getShellServingSync,
  setServingEnabled as setShellServing,
} from "../../shell-server/config.ts";
import { APPS } from "../../app-registry.ts";
import {
  addSharedFolder,
  removeSharedFolder,
  loadPermissions,
  setPermission as storeSetPermission,
  type PermValue,
} from "./store.ts";

// Registry / prefs are inferred-typed .js modules keyed by dynamic ids —
// widen once at the boundary.
const APP_META = APPS as Record<string, { label?: string; icon?: string } | undefined>;
const FONT = '"Share Tech Mono", "VT323", monospace';

export interface SharingView {
  refresh(): Promise<void>;
  focusName(): void;
  dispose(): void;
}

interface Hooks {
  // Escape in the name field closes the window; the app instance wires this
  // to its own hide().
  requestHide(): void;
}

function sharingView(cx: ViewCx, hooks: Hooks): { root: Window } & Omit<SharingView, "dispose"> {
  const enabled = signal(true);
  const hostname = signal("");
  const folders = signal<string[]>([]);
  const perms = signal<Array<{ appId: string; value: PermValue }>>([]);
  const status = signal("");
  const webOn = signal(false);
  const shellOn = signal(false);

  function setStatus(text: string): void {
    status.set(text);
  }

  // ── shared recipes ──

  // A square accent-tinted icon badge — the visual anchor of the header and
  // each service row.
  function iconTile(name: string, size: number, iconSize: number): Box {
    return new Box()
      .flexNone()
      .flexRow()
      .justify("center")
      .w(size)
      .h(size)
      .bg(accent(0.1))
      .border(accent(0.35))
      .child(new Icon(name).w(iconSize).h(iconSize).color(accent(0.9)));
  }

  // An LED that lights green (with a soft glow) when its signal is on and
  // rests as a hollow dim ring when off.
  function led(on: ReadSignal<boolean>): Dot {
    return new Dot(8)
      .bindColor(computed(() => (on.get() ? success(0.9) : "transparent")))
      .bindStyle(
        "box-shadow",
        computed(() =>
          on.get()
            ? `0 0 6px ${success(0.6)}, 0 0 0 1px ${success(0.5)}`
            : `inset 0 0 0 1px ${fg(0.3)}`,
        ),
      );
  }

  const hint = (text: string): Label =>
    new Label().size(13).lineHeight(1.45).color(fg(0.55)).text(text);

  // Full-bleed panel: Panel chrome with the horizontal padding moved onto the
  // title/rows/footer, so row hover washes run edge to edge.
  function flushPanel(title: string): Panel {
    const p = new Panel(title).padX(0).gap(4);
    p.titleWidget?.padX(10);
    return p;
  }

  // ── data ──
  async function refreshFolders(): Promise<void> {
    folders.set(await getSharedPaths());
  }

  async function refreshPermissions(): Promise<void> {
    perms.set(await loadPermissions());
  }

  async function refresh(): Promise<void> {
    const id = await getIdentity();
    enabled.set(await getSharingEnabled());
    hostname.set(id.hostname);
    hostInput.value(id.hostname);
    webOn.set(getServingEnabledSync());
    shellOn.set(getShellServingSync());
    await refreshFolders();
    await refreshPermissions();
    setStatus("");
  }

  // ── actions ──
  async function saveHostname(): Promise<void> {
    const next = hostInput.getValue().trim();
    if (!next) {
      setStatus("Name cannot be empty.");
      hostInput.focus();
      return;
    }
    const id = await getIdentity();
    if (next !== id.hostname) {
      await setHostname(next);
      // Tell peers right away if the lobby is up; otherwise the new name
      // goes out on the next hello when net-fs comes online.
      if (isStarted()) broadcastHello();
      vfsInvalidate("/Network");
    }
    hostname.set(next);
    setStatus("Saved.");
  }

  function shuffleHostname(): void {
    hostInput.value(randomHostname()).selectAll();
    setStatus("");
  }

  async function addFolder(): Promise<void> {
    const picked = await pickPath({
      title: "Add Shared Folder",
      mode: "directory",
      startPath: "/Home",
      okLabel: "Share",
    });
    if (!picked) return;
    const result = await addSharedFolder(picked);
    if (result === "reserved") {
      setStatus("Can't share " + picked + ".");
      return;
    }
    if (result === "duplicate") {
      setStatus("Already shared.");
      return;
    }
    await refreshFolders();
    setStatus("Added " + picked + ".");
  }

  async function removeFolder(path: string): Promise<void> {
    await removeSharedFolder(path);
    await refreshFolders();
    setStatus("Removed " + path + ".");
  }

  async function setPermission(appId: string, value: string): Promise<void> {
    await storeSetPermission(appId, value);
    await refreshPermissions();
  }

  // ── header band: icon + title + live status LED + the master switch ──
  const statusLine = computed(() =>
    enabled.get() ? `Visible on YoreNet as “${hostname.get()}”` : "Off — invisible to peers",
  );

  const header = new Box()
    .flexRow()
    .gap(10)
    .child(iconTile("share", 40, 22))
    .child(
      new Box()
        .flexCol()
        .gap(3)
        .grow()
        .minW(0)
        .child(new Bold().size(19).letterSpacing(0.04).text("File Sharing"))
        .child(
          new Box()
            .flexRow()
            .gap(6)
            .child(led(enabled))
            .child(new Span().size(13).color(fg(0.6)).ellipsis().bindText(statusLine)),
        ),
    )
    .child(
      new FieldLabel()
        .flexRow()
        .flexNone()
        .gap(6)
        .cursor("pointer")
        .tooltip("Enable file sharing")
        .child(
          new Checkbox()
            .m(0)
            .bindChecked(enabled)
            .onChange(async (on) => {
              await setSharingEnabled(on);
              enabled.set(on);
              setStatus(on ? "Sharing on." : "Sharing off.");
            }),
        )
        .child(
          new Span()
            .size(14)
            .color(fg(0.75))
            .bindText(computed(() => (enabled.get() ? "On" : "Off"))),
        ),
    );

  // ── computer name ──
  // NOTE the classic sheet's `.yore-sharing-hostname` face rules (13px inherit
  // font, 5px 8px padding, accent-.06 bg) were DEAD — base.css's
  // `input[type="text"]` (0-1-1) outranked the class (0-1-0) — so the real
  // rendering was the base control face: 14px VT323, 4px 6px padding,
  // --bg-input. Mirror what actually painted, not the dead declarations.
  const hostInput = new Input()
    .size(16)
    .h("auto")
    .padY(4)
    .padX(6)
    .color(fg(0.9))
    .maxLen(64)
    .attr("spellcheck", "false")
    .attr("autocomplete", "off")
    // base.css `input:focus` also paints an inset outline (accent .6, offset
    // -1) that the classic sheet's `outline: none` (lower specificity) never
    // suppressed — restore it over the Input default's `outline: none`.
    .focusStyle((s) =>
      s
        .border(accent(0.7))
        .bg(accent(0.12))
        .outline(`1px solid ${accent(0.6)}`)
        .outlineOffset(-1),
    )
    .onEnter(() => void saveHostname())
    .onEscape(() => hooks.requestHide());

  const shuffleBtn = new Button()
    .tint()
    .flexRow()
    .justify("center")
    .w(28)
    .p(0)
    .aspectRatio(1)
    .tooltip("Generate a new name")
    .onClick(() => shuffleHostname())
    .child(new Icon("reload").w(16).h(16));

  const namePanel = new Panel("Computer Name")
    .gap(6)
    .child(
      new Box()
        .flexRow()
        .items("stretch")
        .gap(6)
        .child(hostInput)
        .child(shuffleBtn)
        .child(new Button("Save").tint().onClick(() => void saveHostname())),
    )
    .child(hint("How your computer appears under /Network — here and on peers."));

  // ── shared folders ──
  const folderRows = each(
    computed(() => (folders.get().length ? folders.get() : [" empty"])),
    (path) =>
      path === " empty"
        ? new EmptyState("No folders shared.").padY(8)
        : new Box()
            .flexRow()
            .gap(8)
            .padY(4)
            .padX(10)
            .hover((s) => s.bg(accent(0.08)))
            .child(new Icon("folder").w(16).h(16).color(accent(0.8)).flexNone())
            .child(new Span().grow().color(fg(0.95)).ellipsis().text(path))
            .child(
              new GhostButton()
                .size(16)
                .lineHeight(1)
                .rounded(0)
                .padY(0)
                .padX(5)
                .color(fg(0.6))
                .hover((s) => s.color(accent(1)).border(accent(0.5)).bg(accent(0.1)))
                .tooltip("Stop sharing")
                .onClick(() => void removeFolder(path))
                .child(new Icon("cancel")),
            ),
  )
    .flexCol()
    .maxH(132)
    .scrollY();

  const foldersPanel = flushPanel("Shared Folders")
    .child(folderRows)
    .child(
      new Box()
        .flexRow()
        .gap(8)
        .padX(10)
        .padT(2)
        .child(hint("Peers can browse these and drop files in.").grow())
        .child(
          new Button()
            .icon("plus", "Add Folder…")
            .flexNone()
            .onClick(() => void addFolder()),
        ),
    );

  // Everything gated by the master switch dims (and stops taking clicks) when
  // it's off, so the relationship reads at a glance.
  const gated = new Box()
    .flexCol()
    .gap(10)
    .transition("opacity 120ms ease")
    .bindStyle(
      "opacity",
      computed(() => (enabled.get() ? "1" : "0.45")),
    )
    .bindStyle(
      "pointer-events",
      computed(() => (enabled.get() ? "auto" : "none")),
    )
    .child(namePanel)
    .child(foldersPanel);

  // ── services (net-web site + remote shell) ──
  function serviceRow(opts: {
    icon: string;
    name: string;
    desc: string;
    on: typeof webOn;
    tooltip: string;
    onToggle: (on: boolean) => void;
  }): Widget {
    return new FieldLabel()
      .flexRow()
      .gap(10)
      .padY(6)
      .padX(10)
      .cursor("pointer")
      .hover((s) => s.bg(accent(0.06)))
      .child(iconTile(opts.icon, 30, 16))
      .child(
        new Box()
          .flexCol()
          .gap(2)
          .grow()
          .minW(0)
          .child(new Span().size(16).color(fg(0.92)).text(opts.name))
          .child(new Span().size(13).lineHeight(1.35).color(fg(0.55)).text(opts.desc)),
      )
      .child(led(opts.on))
      .child(
        new Checkbox()
          .m(0)
          .flexNone()
          .tooltip(opts.tooltip)
          .bindChecked(opts.on)
          .onChange(opts.onToggle),
      );
  }

  const servicesPanel = flushPanel("Services")
    .child(
      serviceRow({
        icon: "globe",
        name: "Web Site",
        desc: "Peers browse your site in Surf; edit its pages in Weave.",
        on: webOn,
        tooltip: "Serve my web site",
        onToggle: (on) => {
          setServingEnabled(on);
          webOn.set(on);
          setStatus(on ? "Web site on." : "Web site off.");
        },
      }),
    )
    .child(new Box().borderTop(accent(0.15)))
    .child(
      serviceRow({
        icon: "terminal",
        name: "Remote Shell",
        desc: "Guests telnet (:23) / ssh (:22) in; peers open a Remote tab (consent required).",
        on: shellOn,
        tooltip: "Allow remote shell",
        onToggle: (on) => {
          setShellServing(on);
          shellOn.set(on);
          setStatus(on ? "Remote shell on (telnet :23, ssh :22, YoreNet)." : "Remote shell off.");
        },
      }),
    );

  // ── script permissions (issue #66) ──
  const permRows = each(
    computed(() =>
      perms.get().length ? perms.get() : [{ appId: " empty", value: "always" as PermValue }],
    ),
    (perm) =>
      perm.appId === " empty"
        ? new EmptyState("No scripts have asked for permission.").padY(8)
        : new Box()
            .flexRow()
            .gap(8)
            .padY(3)
            .padX(10)
            .hover((s) => s.bg(accent(0.08)))
            .child(
              new Icon((APP_META[perm.appId]?.icon || "px-script").replace(/^px-/, ""))
                .w(16)
                .h(16)
                .color(accent(0.8))
                .flexNone(),
            )
            .child(
              new Span()
                .grow()
                .color(fg(0.95))
                .ellipsis()
                .text(APP_META[perm.appId]?.label || perm.appId),
            )
            .child(
              new Select([
                { value: "always", label: "Always" },
                { value: "never", label: "Never" },
                { value: "ask", label: "Ask" },
              ])
                .flexNone()
                .minW(80)
                .value(perm.value)
                .onChange((v) => void setPermission(perm.appId, v)),
            ),
  )
    .flexCol()
    .gap(2)
    .maxH(132)
    .scrollY();

  const permsPanel = flushPanel("Script Permissions")
    .child(
      hint("Apps that scripts have asked to control. “Ask” forgets the saved choice.").padX(10),
    )
    .child(permRows);

  // ── transient status line ──
  const statusBar = new Box()
    .flexRow()
    .gap(6)
    .padY(4)
    .padX(8)
    .bg(accent(0.06))
    .borderLeft(accent(0.5), 3)
    .bindVisible(computed(() => !!status.get()))
    .child(new Icon("info-box").w(14).h(14).color(accent(0.9)).flexNone())
    .child(new Span().size(14).color(fg(0.85)).bindText(status));

  const root = new Window(cx.chrome)
    .title("Sharing")
    .gap(10)
    .padY(14)
    .padX(14)
    .font(FONT)
    .size(16)
    .w(384)
    .color(fg(0.9))
    .child(header)
    .child(gated)
    .child(servicesPanel)
    .child(permsPanel)
    .child(statusBar);

  return {
    root,
    refresh,
    focusName: () => void hostInput.selectAll(),
  };
}

export function buildSharingView(chrome: WindowChrome, hooks: Hooks): SharingView {
  const { refresh, focusName, dispose } = mountView(chrome, (cx) => sharingView(cx, hooks));
  return { refresh, focusName, dispose };
}
