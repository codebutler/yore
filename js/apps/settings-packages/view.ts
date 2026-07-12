// Add/Remove Programs view, on the sdk/gui toolkit (DOM-free). Lists every
// catalog package with install status / size / version / owning app, and
// offers Install / Update / Remove. Install + Update run the shared Setup
// wizard via ensurePackage(); Remove ejects the mounted volume and moves the
// .iso to the Trash (the same effect as deleting it in Filer). The `linux`
// guest image is an ordinary channel row — no special-casing. "files"-kind
// packages (Butler's LLM models — js/packages/files-install.js) install into
// the browser Cache API instead of an .iso: status comes from filesStatus()
// and Remove drops the cached files rather than trashing a disc.

import {
  Window,
  Box,
  Label,
  Button,
  Glyph,
  StatusBar,
  ListRow,
  each,
  signal,
  accent,
  fg,
  bgWindow,
  bgInput,
  type ReadSignal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { ensurePackage, CancelError } from "../../packages/install.js";
import { removeFiles } from "../../packages/files-install.js";
import { cacheFileStore } from "../../packages/file-store.js";
import {
  loadPackageRows,
  type Pkg,
  type PkgEntry,
  type DiscRec,
  type Row,
} from "../../packages/status.ts";
import {
  ownerOfPackage,
  APPS,
  listRunningProcesses,
  listActiveServices,
  quitApp,
} from "../../app-registry.js";
import { moveToTrash, stat } from "../../vfs/index.js";
import { ejectBySourceId } from "../../vfs/iso-mount.js";
import { confirmDialog } from "../../dialog.js";

const DISCS_DIR = "/Home/Library/Discs";
const APP_LABELS = APPS as Record<string, { label?: string } | undefined>;

// Poll `pred` until true or `ms` elapses (quitApp's teardown is deferred, so
// "did the owner stop?" can't be read synchronously right after it resolves).
async function waitFor(pred: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
}

function fmtSize(bytes?: number): string {
  if (!bytes) return "";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : `${Math.round(bytes / 1e6)} MB`;
}

// Channel versions are small ints for in-repo discs and a 64-hex content hash
// for the linux image; truncate long hashes so the row stays readable.
function fmtVersion(v: number | string | undefined | null): string {
  if (v === undefined || v === null || v === "") return "";
  const s = String(v);
  return s.length > 16 ? `${s.slice(0, 12)}…` : s;
}

function ownerLabel(pkgId: string): string {
  const owner = ownerOfPackage(pkgId) as string | null;
  return owner ? APP_LABELS[owner]?.label || owner : "—";
}

// Remove-while-running guard (#401): is the app that declares this package
// currently running? Covers window/tray-kept apps (linux's resident kernel is
// tray-kept) via the process roster, and window-less background services via
// the service roster (linux registers its service under its app id).
function runningOwner(pkgId: string): string | null {
  const owner = ownerOfPackage(pkgId) as string | null;
  if (!owner) return null;
  const running =
    listRunningProcesses().some((p: { id: string }) => p.id === owner) ||
    listActiveServices().some((s: { id: string }) => s.id === owner);
  return running ? owner : null;
}

export interface PackagesView {
  refresh(): void;
  dispose(): void;
}

function packagesView(cx: ViewCx): { root: Window } & Omit<PackagesView, "dispose"> {
  const rows = signal<Row[]>([]);
  const busy = signal(false);
  const status = signal("");

  async function refresh(): Promise<void> {
    const loaded = await loadPackageRows();
    rows.set(loaded);
    const installed = loaded.filter((r) => r.state !== "missing").length;
    status.set(
      `${loaded.length} package${loaded.length === 1 ? "" : "s"} · ${installed} installed`,
    );
  }

  async function doInstall(pkg: Pkg): Promise<void> {
    if (busy.get()) return;
    busy.set(true);
    try {
      await ensurePackage(pkg.pkgId);
    } catch (err) {
      // A user cancel is expected; surface anything else.
      if (!(err instanceof CancelError)) {
        status.set(`Couldn't install ${pkg.title}: ${(err as Error).message}`);
      }
    } finally {
      busy.set(false);
      void refresh();
    }
  }

  async function doUninstall(pkg: Pkg, rec: DiscRec | null): Promise<void> {
    if (busy.get()) return;
    // Remove-while-running guard (#401): removing a package out from under
    // its running owner (linux's resident kernel) is surprising — offer to
    // shut the app down as part of the removal instead of silently yanking it.
    const owner = runningOwner(pkg.pkgId);
    const label = owner ? APP_LABELS[owner]?.label || owner : "";
    const ok = await confirmDialog(
      owner
        ? `${label} is currently running and using ${pkg.title}. Shut down ${label} and remove the package?`
        : pkg.kind === "files"
          ? `Remove ${pkg.title}? Its ${fmtSize(pkg.bytes)} of downloaded files will be deleted.`
          : `Remove ${pkg.title}? Its ${fmtSize(pkg.bytes)} disc image will be moved to the Trash.`,
      {
        title: "Remove Package",
        okLabel: owner ? "Shut Down & Remove" : "Remove",
        cancelLabel: "Cancel",
      },
    );
    if (!ok) return;
    busy.set(true);
    try {
      if (owner) {
        await quitApp(owner);
        // quitApp resolves before its deferred teardown runs (a windowless app
        // tears down on a SHOW_HIDE_MS timer), and can be vetoed outright by a
        // close prompt. Wait (bounded) for the owner to actually stop; if it
        // never does, it was cancelled — abort without touching the files.
        const stopped = await waitFor(() => !runningOwner(pkg.pkgId), 3000);
        if (!stopped) {
          status.set(`${label} is still running — ${pkg.title} was not removed.`);
          return;
        }
      }
      if (pkg.kind === "files" && pkg.manifest) {
        await removeFiles(pkg as PkgEntry, (await pkg.manifest()).default, cacheFileStore());
      } else {
        if (rec?.id) ejectBySourceId(rec.id); // drop the mounted volume first
        await moveToTrash(`${DISCS_DIR}/${pkg.isoName}`);
        // Sidecar cleanup (#401): trash any extra files the package declares
        // (linux's offline channel sidecar). Best-effort — skip missing paths.
        for (const p of pkg.removeAlso || []) {
          if (await stat(p)) await moveToTrash(p);
        }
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
    return new Button(label)
      .when(danger, (b) => b.color(accent(1)))
      .bindDisabled(busy as ReadSignal<boolean>)
      .onClick(onClick);
  }

  function buildRow(r: Row): Box {
    const { pkg, state, rec } = r;
    const statusText =
      state === "current" ? "Installed" : state === "stale" ? "Update available" : "Not installed";
    // Show the INSTALLED version when present (the recorded pkgVersion) so the
    // currently-downloaded build is visible — the linux channel especially.
    const installedVer =
      state !== "missing" && rec?.pkgVersion ? ` · v${fmtVersion(rec.pkgVersion)}` : "";
    const actions = new Box().flexNone().flexRow().gap(6);
    if (state === "missing") {
      actions.child(actionBtn("Install", () => void doInstall(pkg)));
    } else {
      if (state === "stale") actions.child(actionBtn("Update", () => void doInstall(pkg)));
      actions.child(actionBtn("Remove", () => void doUninstall(pkg, rec), true));
    }
    // ListRow (sdk/gui/toolkit.ts) bakes the canonical selectable-row recipe:
    // flexRow + centered items, 8px gap, 6px/10px padding, pointer cursor,
    // accent(0.1) hover wash. This row's card look (border + bg) is an
    // app-specific extra layered on top, not part of the shared recipe.
    // Normalization ledger vs the pre-ListRow hand-roll: gap 10→8, padY 8→6
    // (converged onto the canonical density instead of reproducing the
    // one-off values); padX was already 10, unchanged.
    return new ListRow({
      // .px-icon masks size at 1em (16px here), so the CD/disc glyphs were
      // dwarfed by their 28px box. Pin the box font-size so the mask fills it
      // and center it (raster app icons already fill via cb-blueprint-img).
      leading: new Box()
        .w(28)
        .h(28)
        .flexNone()
        .flexRow()
        .items("center")
        .justify("center")
        .size(24)
        .child(new Glyph(pkg.icon || "px-cd")),
      trailing: actions,
    })
      .border(fg(0.18))
      .bg(bgInput())
      .child(
        new Box()
          .grow()
          .minW(0)
          .flexCol()
          .child(new Label().weight(700).text(pkg.title))
          .child(
            new Label()
              .color(fg(0.65))
              .text(
                `${ownerLabel(pkg.pkgId)} · ${fmtSize(pkg.bytes)} · ${statusText}${installedVer}`,
              ),
          ),
      );
  }

  void refresh();

  const root = new Window(cx.chrome)
    .title("Add/Remove Programs")
    .fill()
    .bg(bgWindow())
    .child(
      new Label()
        .padY(10)
        .padX(12)
        .color(fg(0.75))
        .borderBottom(fg(0.2))
        .text(
          "Currently available packages. Install a package to download and mount it; remove one to free its storage.",
        ),
    )
    .child(each(rows, buildRow).grow().scrollY().p(6).flexCol().gap(4))
    .child(new StatusBar().child(new Label().bindText(status)));

  return { root, refresh: () => void refresh() };
}

export function buildPackagesView(chrome: WindowChrome): PackagesView {
  const { refresh, dispose } = mountView(chrome, packagesView);
  return { refresh, dispose };
}
