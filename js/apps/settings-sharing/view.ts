// Sharing settings view, on the sdk/gui toolkit (DOM-free). Master
// enable/disable, computer name (visible to peers under /Network), the list of
// folders peers can browse + drop files into, the net-web "serve my site"
// switch, and the script-permissions table (issue #66). Writes flow through
// js/net-fs/identity.js; a hostname/folder save triggers a hello re-broadcast
// so connected peers pick up the change immediately.

import {
  Window,
  Box,
  Label,
  Widget,
  Button,
  GhostButton,
  Checkbox,
  Select,
  Input,
  Icon,
  signal,
  computed,
  each,
  accent,
  fg,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import {
  getIdentity,
  setHostname,
  getSharedPaths,
  setSharedPaths,
  getSharingEnabled,
  setSharingEnabled,
} from "../../net-fs/identity.js";
import { randomHostname } from "../../net-fs/hostnames.js";
import { broadcastHello, isStarted } from "../../net-fs/lobby.js";
import { invalidate as vfsInvalidate } from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";
import { getServingEnabledSync, setServingEnabled } from "../../net-web/config.js";
import { loadOrCreate, setPref } from "../../identity.js";
import { PERMISSIONS_PREF_KEY } from "../../scripting/permissions.js";
import { APPS } from "../../app-registry.js";

// Post-pick guard: the picker shows everything, so we refuse these
// system / owner-private slots after the user picks. Keep paths
// fully qualified so a deep-nested look-alike (e.g. /Work/Desktop)
// wouldn't accidentally match.
const RESERVED = new Set(["/Home/Trash", "/Home/Desktop"]);
// Prefix-blocked subtrees: any path inside these can't be shared
// either. /Home/Library holds Mail/Calendar/Cards data + the
// taskbar's Launcher pins — sharing those leaks private state and
// (for Launcher) confuses what "shared" even means.
const RESERVED_PREFIXES = ["/Home/Library"];

function isReserved(path: string): boolean {
  if (RESERVED.has(path)) return true;
  return RESERVED_PREFIXES.some((p) => path === p || path.startsWith(p + "/"));
}

// Registry / prefs are inferred-typed .js modules keyed by dynamic ids —
// widen once at the boundary.
const APP_LABELS = APPS as Record<string, { label?: string } | undefined>;
type PermValue = "always" | "never";
type PermMap = Record<string, PermValue>;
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
  const folders = signal<string[]>([]);
  const perms = signal<Array<{ appId: string; value: PermValue }>>([]);
  const status = signal("");

  // The classic sheet's shared button recipe (`font: inherit` resets the base
  // sheet's 14px/18px control sizing back to the body's 13px/normal).
  function sharingBtn(label?: string): Button {
    return new Button(label)
      .size(13)
      .lineHeight("normal")
      .bg(accent(0.08))
      .border(accent(0.35))
      .rounded(0)
      .minW(0) // classic parity — content-sized, no dialog minimum
      .padX(12)
      .padY(4)
      .hover((s) => s.bg(accent(0.18)))
      .active((s) => s.bg(accent(0.18)));
  }

  function sectionLabel(text: string): Widget {
    return new Widget("span").opacity(0.7).size(12).text(text);
  }

  function blurb(parts: Array<string | Widget>): Label {
    const l = new Label().opacity(0.75).lineHeight(1.4);
    for (const part of parts) {
      l.child(typeof part === "string" ? new Widget("span").text(part) : part);
    }
    return l;
  }

  const bold = (text: string) => new Widget("b").text(text);

  // Empty-state placeholder row (base.css's .empty-state look, inline).
  function emptyRow(text: string): Widget {
    return new Label()
      .italic()
      .color(fg(0.55))
      .align("center")
      .padY(18)
      .padX(14)
      .noPointer()
      .text(text);
  }

  function setStatus(text: string): void {
    status.set(text);
  }

  // ── data ──
  async function refreshFolders(): Promise<void> {
    folders.set(await getSharedPaths());
  }

  async function refreshPermissions(): Promise<void> {
    const prefs = (await loadOrCreate()).prefs as Record<string, unknown>;
    const map = (prefs[PERMISSIONS_PREF_KEY] || {}) as PermMap;
    perms.set(
      Object.keys(map)
        .sort()
        .map((appId) => ({ appId, value: map[appId] })),
    );
  }

  async function refresh(): Promise<void> {
    const id = await getIdentity();
    const on = await getSharingEnabled();
    enabled.set(on);
    hostInput.value(id.hostname);
    webCheck.checked(getServingEnabledSync());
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
    if (isReserved(picked)) {
      setStatus("Can't share " + picked + ".");
      return;
    }
    const current = await getSharedPaths();
    if (current.includes(picked)) {
      setStatus("Already shared.");
      return;
    }
    await setSharedPaths([...current, picked]);
    if (isStarted()) broadcastHello();
    // Desktop subscribers listen on /Home/Desktop; bump both so the
    // shared-folder overlay glyph re-renders alongside Filer.
    vfsInvalidate("/Home");
    vfsInvalidate("/Home/Desktop");
    vfsInvalidate("/Network");
    await refreshFolders();
    setStatus("Added " + picked + ".");
  }

  async function removeFolder(path: string): Promise<void> {
    const current = await getSharedPaths();
    await setSharedPaths(current.filter((p: string) => p !== path));
    if (isStarted()) broadcastHello();
    // Desktop subscribers listen on /Home/Desktop; bump both so the
    // shared-folder overlay glyph re-renders alongside Filer.
    vfsInvalidate("/Home");
    vfsInvalidate("/Home/Desktop");
    vfsInvalidate("/Network");
    await refreshFolders();
    setStatus("Removed " + path + ".");
  }

  async function setPermission(appId: string, value: string): Promise<void> {
    const cur = {
      ...(((await loadOrCreate()).prefs as Record<string, unknown>)[PERMISSIONS_PREF_KEY] as
        | PermMap
        | undefined),
    };
    if (value === "ask") delete cur[appId];
    else cur[appId] = value as PermValue;
    await setPref(PERMISSIONS_PREF_KEY, cur);
    await refreshPermissions();
  }

  // ── master switch ──
  const enabledRow = new Widget("label")
    .flexRow()
    .gap(8)
    .cursor("pointer")
    .child(
      new Checkbox()
        .m(0)
        .bindChecked(computed(() => enabled.get()))
        .onChange(async (on) => {
          await setSharingEnabled(on);
          enabled.set(on);
          setStatus(on ? "Sharing on." : "Sharing off.");
        }),
    )
    .child(new Widget("span").text("Enable file sharing"));

  // ── computer name ──
  // NOTE the classic sheet's `.cb-sharing-hostname` face rules (13px inherit
  // font, 5px 8px padding, accent-.06 bg) were DEAD — base.css's
  // `input[type="text"]` (0-1-1) outranked the class (0-1-0) — so the real
  // rendering was the base control face: 14px VT323, 4px 6px padding,
  // --bg-input. Mirror what actually painted, not the dead declarations.
  const hostInput = new Input()
    .size(14)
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

  const shuffleBtn = sharingBtn()
    .flexRow()
    .justify("center")
    .w(28)
    .p(0)
    .aspectRatio(1)
    .tooltip("Generate a new name")
    .onClick(() => shuffleHostname())
    .child(new Icon("reload").w(16).h(16));

  const hostRow = new Widget("label")
    .flexCol()
    .gap(4)
    .child(sectionLabel("Computer Name"))
    .child(
      new Box()
        .flexRow()
        .items("stretch")
        .gap(6)
        .child(hostInput)
        .child(shuffleBtn)
        .child(sharingBtn("Save").onClick(() => void saveHostname())),
    );

  // ── shared folders ──
  const folderList = each(
    computed(() => (folders.get().length ? folders.get() : [" empty"])),
    (path) =>
      path === " empty"
        ? emptyRow("No folders shared.")
        : new Box()
            .flexRow()
            .gap(6)
            .padY(2)
            .padX(4)
            .hover((s) => s.bg(accent(0.08)))
            .child(new Widget("span").grow().color(fg(0.95)).ellipsis().text(path))
            .child(
              new GhostButton()
                .size(13)
                .lineHeight(1)
                .rounded(0)
                .padY(0)
                .padX(5)
                .color(fg(0.7))
                .hover((s) => s.color(accent(1)).border(accent(0.5)).bg(accent(0.1)))
                .tooltip("Stop sharing")
                .onClick(() => void removeFolder(path))
                .child(new Icon("cancel")),
            ),
  )
    .flexCol()
    .gap(2)
    .p(4)
    .maxH(120)
    .scrollY()
    .border(accent(0.25))
    .bg(accent(0.04));

  const sharedSection = new Box()
    .flexCol()
    .gap(4)
    .child(sectionLabel("Shared Folders"))
    .child(folderList)
    .child(
      new Box()
        .flexRow()
        .justify("end")
        .gap(6)
        .child(sharingBtn("Add Folder…").onClick(() => void addFolder())),
    );

  const statusLine = new Label()
    .color(accent(0.95))
    .size(12)
    .bindText(status)
    .bindVisible(computed(() => !!status.get()));

  // Everything gated by the master switch dims when it's off, so the
  // relationship reads at a glance.
  const gated = new Box()
    .flexCol()
    .gap(10)
    .transition("opacity 120ms ease")
    .bindStyle(
      "opacity",
      computed(() => (enabled.get() ? "1" : "0.45")),
    )
    .child(hostRow)
    .child(sharedSection)
    .child(statusLine);

  // ── web site (net-web) ──
  const webCheck = new Checkbox().m(0).onChange((on) => {
    setServingEnabled(on);
    setStatus(on ? "Web site on." : "Web site off.");
  });
  const webRow = new Widget("label")
    .flexRow()
    .gap(8)
    .cursor("pointer")
    .child(webCheck)
    .child(new Widget("span").text("Serve my web site"));

  const divider = () => new Box().borderTop(accent(0.25)).mY(2);

  // ── script permissions (issue #66) ──
  const permList = each(
    computed(() =>
      perms.get().length ? perms.get() : [{ appId: " empty", value: "always" as PermValue }],
    ),
    (perm) =>
      perm.appId === " empty"
        ? emptyRow("No scripts have asked for permission.")
        : new Box()
            .flexRow()
            .gap(6)
            .padY(2)
            .padX(4)
            .hover((s) => s.bg(accent(0.08)))
            .child(
              new Widget("span")
                .grow()
                .color(fg(0.95))
                .ellipsis()
                .text(APP_LABELS[perm.appId]?.label || perm.appId),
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
    .p(4)
    .maxH(120)
    .scrollY()
    .border(accent(0.25))
    .bg(accent(0.04));

  const permsSection = new Box()
    .flexCol()
    .gap(4)
    .child(sectionLabel("Script Permissions"))
    .child(blurb(["Apps that scripts have asked to control. “Ask” forgets the saved choice."]))
    .child(permList);

  const root = new Window(cx.chrome)
    .title("Sharing")
    .gap(10)
    .padY(14)
    .padX(16)
    .font(FONT)
    .size(13)
    .w(280)
    .color(fg(0.9))
    .child(enabledRow)
    .child(
      blurb([
        "When on, peers see your computer in their ",
        bold("/Network"),
        " folder and can browse / drop into the folders below.",
      ]),
    )
    .child(gated)
    .child(divider())
    .child(webRow)
    .child(
      blurb([
        "When on, peers can browse your site in ",
        bold("Surf"),
        ". Edit its pages in Weave.",
      ]),
    )
    .child(divider())
    .child(permsSection);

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
