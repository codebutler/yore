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
import { persisted, requestPersistence } from "../../sdk/system/storage.ts";
import { itemAt } from "../../sdk/std/array.ts";
import { fmtSize, packageRowStatus } from "./status.ts";

export interface PackagesView {
  refresh(): void;
  dispose(): void;
}

function packagesView(cx: ViewCx): { root: Window } & Omit<PackagesView, "dispose"> {
  // Remove-package confirms belong to this control panel's window.
  const rows = signal<PackageInfo[]>([]);
  const busy = signal(false);
  const status = signal("");

  const protection = signal<boolean | null | undefined>(undefined);
  const requestingProtection = signal(false);
  const requestDenied = signal(false);

  async function refreshProtection(): Promise<void> {
    if (requestingProtection.get()) return;
    protection.set(undefined);
    const current = await persisted();
    protection.set(current);
    if (current) requestDenied.set(false);
  }

  async function keepFiles(): Promise<void> {
    if (requestingProtection.get() || protection.get() !== false) return;
    requestingProtection.set(true);
    try {
      const granted = await requestPersistence();
      protection.set(granted);
      requestDenied.set(granted === false);
    } finally {
      requestingProtection.set(false);
    }
  }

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
      pkg.kind === "remote-image"
        ? `Remove ${pkg.title}? This deletes the cached image, system changes, and Linux home folder.${owner ? " Linux will shut down." : ""}`
        : owner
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
    const status = packageRowStatus(pkg);
    const statusLine = new Text().foreground(fg(0.65)).text(status.line);
    if (pkg.unavailableReason) statusLine.tooltip(pkg.unavailableReason);
    const actions = new Box().flexNone().flexRow().gap(6);
    for (const action of status.actions)
      actions.child(
        action === "Remove"
          ? actionBtn("Remove", () => void doUninstall(pkg), true)
          : actionBtn(action, () => void doInstall(pkg)),
      );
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
      new Box()
        .flexCol()
        .items("start")
        .gap(4)
        .padY(8)
        .padX(12)
        .borderBottom(fg(0.2))
        .child(
          new Text().bindText(
            computed(() => {
              if (requestingProtection.get()) return "Requesting storage protection…";
              switch (protection.get()) {
                case true:
                  return "Your files are protected from automatic removal.";
                case false:
                  return requestDenied.get()
                    ? "Storage protection was denied. The browser may remove your files when storage is low."
                    : "The browser may remove your files when storage is low.";
                case null:
                  return "Storage protection is unavailable.";
                case undefined:
                  return "Checking storage protection…";
              }
            }),
          ),
        )
        .child(
          new Button()
            .text("Keep my files when storage is low")
            .bindEnabled(computed(() => protection.get() === false && !requestingProtection.get()))
            .onClick(() => void keepFiles()),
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

  return {
    root,
    refresh: () => {
      void refresh();
      void refreshProtection();
    },
  };
}

export function buildPackagesView(window: Window): PackagesView {
  const {
    handle: { refresh },
    dispose,
  } = mountView(window, packagesView);
  return { refresh, dispose };
}
