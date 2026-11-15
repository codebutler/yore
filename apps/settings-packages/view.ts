// Packages view, on the sdk/gui toolkit (DOM-free). Lists every
// catalog package with install status / size / version / owning app, and
// offers Install / Update / Remove. Install + Update run the shared Setup
// wizard via ensurePackage(); Remove ejects the mounted volume and moves the
// .iso to the Trash (the same effect as deleting it in Filer). The `linux`
// guest image is an ordinary channel row — no special-casing. "files"-kind
// packages (Butler's LLM models — sdk/system/packages/internal/files-install.js) install into
// the browser Cache API instead of an .iso: status comes from filesStatus()
// and Remove drops the cached files rather than trashing a disc.

import { computed, signal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Button,
  Icon,
  StatusBar,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  inputColor as bgInput,
  Text,
  ListView,
  type ListViewRow,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import {
  install as installPackage,
  packages as loadPackages,
  remove as removePackage,
  type PackageInfo,
} from "../../sdk/system/packages.ts";
import { confirmDialog } from "../../sdk/system/dialog.ts";
import { itemAt } from "../../sdk/std/array.ts";

function fmtSize(bytes?: number): string {
  if (!bytes) return "";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return bytes < 1e6
    ? `${String(Math.round(bytes / 1e3))} KB`
    : `${String(Math.round(bytes / 1e6))} MB`;
}

// Channel versions are small ints for in-repo discs and a 64-hex content hash
// for the linux image; truncate long hashes so the row stays readable.
function fmtVersion(v: number | string | undefined | null): string {
  if (v === undefined || v === null || v === "") return "";
  const s = String(v);
  return s.length > 16 ? `${s.slice(0, 12)}…` : s;
}

export interface PackagesView {
  refresh(): void;
  dispose(): void;
}

function packagesView(cx: ViewCx): { root: Window } & Omit<PackagesView, "dispose"> {
  // Remove-package confirms belong to this control panel's window.
  const rows = signal<PackageInfo[]>([]);
  const busy = signal(false);
  const status = signal("");

  async function refresh(): Promise<void> {
    const loaded = await loadPackages();
    rows.set(loaded);
    const installed = loaded.filter((r) => r.state !== "missing").length;
    status.set(
      `${String(loaded.length)} package${loaded.length === 1 ? "" : "s"} · ${String(installed)} installed`,
    );
  }

  async function doInstall(pkg: PackageInfo): Promise<void> {
    if (busy.get()) return;
    busy.set(true);
    try {
      await installPackage(pkg.id); // a user cancel resolves quietly (false)
    } catch (err) {
      status.set(`Couldn't install ${pkg.title}: ${(err as Error).message}`);
    } finally {
      busy.set(false);
      void refresh();
    }
  }

  async function doUninstall(pkg: PackageInfo): Promise<void> {
    if (busy.get()) return;
    // Remove-while-running guard (#401): removing a package out from under
    // its running owner (linux's resident kernel) is surprising — offer to
    // shut the app down as part of the removal instead of silently yanking it.
    const owner = pkg.running;
    const label = pkg.ownerTitle;
    const ok = await confirmDialog(
      owner
        ? `${label} is currently running and using ${pkg.title}. Shut down ${label} and remove the package?`
        : pkg.kind === "files"
          ? `Remove ${pkg.title}? Its ${fmtSize(pkg.bytes)} of downloaded files will be deleted.`
          : `Remove ${pkg.title}? Its ${fmtSize(pkg.bytes)} disc image will be moved to the Trash.`,
      {
        parent: cx.window,
        title: "Remove Package",
        okLabel: owner ? "Shut Down & Remove" : "Remove",
        cancelLabel: "Cancel",
      },
    );
    if (!ok) return;
    busy.set(true);
    try {
      // remove() shuts the owner down first; if it won't stop (a vetoed close
      // prompt), nothing is touched.
      if (!(await removePackage(pkg.id))) {
        status.set(`${label} is still running — ${pkg.title} was not removed.`);
        return;
      }
      status.set(`${pkg.title} removed.`);
    } catch (err) {
      status.set(`Couldn't remove ${pkg.title}: ${(err as Error).message}`);
    } finally {
      busy.set(false);
      void refresh();
    }
  }

  // Standard Button face; danger rows tint the label accent.
  function actionBtn(label: string, onClick: () => void, danger = false): Button {
    const button = new Button()
      .text(label)
      .bindEnabled(computed(() => !busy.get()))
      .onClick(onClick);
    return danger ? button.foreground(accent(1)) : button;
  }

  function buildRow(pkg: PackageInfo, row: ListViewRow): ListViewRow {
    const { state } = pkg;
    const statusText =
      state === "current"
        ? "Installed"
        : state === "stale"
          ? "Update available"
          : state === "unavailable"
            ? "Not available on this computer"
            : "Not installed";
    // Show the INSTALLED version when present (the recorded pkgVersion) so the
    // currently-downloaded build is visible — the linux channel especially.
    const installedVer = pkg.installedVersion ? ` · v${fmtVersion(pkg.installedVersion)}` : "";
    const statusLine = new Text()
      .foreground(fg(0.65))
      .text(`${pkg.ownerTitle} · ${fmtSize(pkg.bytes)} · ${statusText}${installedVer}`);
    if (pkg.unavailableReason) statusLine.tooltip(pkg.unavailableReason);
    const actions = new Box().flexNone().flexRow().gap(6);
    // An unavailable package offers no button; its status line says why on hover.
    if (state === "unavailable") {
      // nothing to act on
    } else if (state === "missing") {
      actions.child(actionBtn("Install", () => void doInstall(pkg)));
    } else {
      if (state === "stale") actions.child(actionBtn("Update", () => void doInstall(pkg)));
      actions.child(actionBtn("Remove", () => void doUninstall(pkg), true));
    }
    // ListRow (sdk/gui/toolkit.ts) bakes the canonical selectable-row recipe:
    // flexRow + centered items, 8px gap, 6px/10px padding, pointer cursor,
    // accent(0.1) hover wash. This row's card look (border + bg) is an
    // app-specific extra layered on top, not part of the shared recipe.
    // Normalization ledger vs the pre-ListRow hand-roll: gap 10→8, padY 8→6
    // (converged onto the canonical density instead of reproducing the
    // one-off values); padX was already 10, unchanged.
    return (
      row
        // .px-icon masks size at 1em (16px here), so the CD/disc glyphs were
        // dwarfed by their 28px box. Pin the box font-size so the mask fills it
        // and center it (raster app icons already fill via yore-blueprint-img).
        .leading(
          new Box()
            .w(28)
            .h(28)
            .flexNone()
            .flexRow()
            .items("center")
            .justify("center")
            .size(24)
            .child(
              new Text().style("inline").child(new Icon((pkg.icon || "px-cd").replace(/^px-/, ""))),
            ),
        )
        .trailing(actions)
        .border(fg(0.18))
        .background(bgInput())
        .child(
          new Box()
            .grow()
            .minW(0)
            .flexCol()
            .child(new Text().weight("bold").text(pkg.title))
            .child(statusLine),
        )
    );
  }

  void refresh();

  const root = cx.window;
  root.title("Packages").fill().background(bgWindow());
  root
    .child(
      new Text()
        .padY(10)
        .padX(12)
        .foreground(fg(0.75))
        .borderBottom(fg(0.2))
        .text(
          "Currently available packages. Install a package to download and mount it; remove one to free its storage.",
        ),
    )
    .child(
      new ListView<string>()
        .noBorder()

        .picking(false)
        .onRowNeeded(({ index, row }) => {
          const pkg = itemAt(rows.get(), index);
          if (pkg) buildRow(pkg, row);
        })
        .bindRows(
          computed(() =>
            rows.get().map((pkg) => ({
              id: pkg.id,
              label: pkg.title,
              detail: `${pkg.state} ${pkg.installedVersion ?? ""} ${pkg.version}`,
            })),
          ),
        )
        .grow()
        .p(6)
        .gap(4),
    )
    .child(new StatusBar().child(new Text().bindText(status)));

  return { root, refresh: () => void refresh() };
}

export function buildPackagesView(window: Window): PackagesView {
  const { refresh, dispose } = mountView(window, packagesView);
  return { refresh, dispose };
}
