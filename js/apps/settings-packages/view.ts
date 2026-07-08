// Add/Remove Programs view, on the sdk/gui toolkit (DOM-free). Lists every
// catalog package with install status / size / version / owning app, and
// offers Install / Update / Remove. Install + Update run the shared Setup
// wizard via ensureDisc(); Remove ejects the mounted volume and moves the
// .iso to the Trash (the same effect as deleting it in Filer). The `linux`
// guest image is an ordinary channel row — no special-casing.

import {
  Window,
  Box,
  Label,
  Button,
  Glyph,
  StatusBar,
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
import { listPackages } from "../../packages/registry.js";
import { resolvePackageEntry } from "../../packages/channel.js";
import { ensureDisc, CancelError } from "../../packages/install.js";
import { ownerOfPackage, APPS } from "../../app-registry.js";
import { stat, moveToTrash } from "../../vfs/index.js";
import { ejectBySourceId } from "../../vfs/iso-mount.js";
import { confirmDialog } from "../../dialog.js";

const DISCS_DIR = "/Home/Library/Discs";

// Registry/VFS are inferred-typed .js modules — widen once at the boundary.
interface Pkg {
  pkgId: string;
  title: string;
  isoName: string;
  bytes?: number;
  version?: number | string;
  channel?: boolean;
  icon?: string;
}
interface DiscRec {
  id?: string;
  pkgVersion?: number | string;
}
type PkgState = "missing" | "current" | "stale";
interface Row {
  pkg: Pkg;
  state: PkgState;
  rec: DiscRec | null;
}
const APP_LABELS = APPS as Record<string, { label?: string } | undefined>;

function fmtSize(bytes?: number): string {
  if (!bytes) return "";
  return bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : `${Math.round(bytes / 1e6)} MB`;
}

// Channel versions are small ints for in-repo discs and a 64-hex content hash
// for the linux image; truncate long hashes so the row stays readable.
function fmtVersion(v: number | string | undefined | null): string {
  if (v === undefined || v === null || v === "") return "";
  const s = String(v);
  return s.length > 16 ? `${s.slice(0, 12)}…` : s;
}

async function pkgStatus(pkg: Pkg): Promise<{ state: PkgState; rec: DiscRec | null }> {
  const rec = (await stat(`${DISCS_DIR}/${pkg.isoName}`)) as DiscRec | null;
  if (!rec) return { state: "missing", rec: null };
  return { state: rec.pkgVersion === pkg.version ? "current" : "stale", rec };
}

function ownerLabel(pkgId: string): string {
  const owner = ownerOfPackage(pkgId) as string | null;
  return owner ? APP_LABELS[owner]?.label || owner : "—";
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
    // Resolve channel packages (omnia, linux) to their live version/size from
    // latest.json so "Update available" + size are accurate (#297); offline
    // falls back to the installed/seed row.
    const pkgs = (await Promise.all(
      (listPackages() as Pkg[]).map((p) =>
        p.channel ? resolvePackageEntry(p.pkgId, { stat }) : p,
      ),
    )) as Pkg[];
    const statuses = await Promise.all(pkgs.map(pkgStatus));
    rows.set(pkgs.map((pkg, i) => ({ pkg, ...statuses[i] })));
    const installed = statuses.filter((s) => s.state !== "missing").length;
    status.set(`${pkgs.length} package${pkgs.length === 1 ? "" : "s"} · ${installed} installed`);
  }

  async function doInstall(pkg: Pkg): Promise<void> {
    if (busy.get()) return;
    busy.set(true);
    try {
      await ensureDisc(pkg.pkgId);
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
    const ok = await confirmDialog(
      `Remove ${pkg.title}? Its ${fmtSize(pkg.bytes)} disc image will be moved to the Trash.`,
      { title: "Remove Package", okLabel: "Remove", cancelLabel: "Cancel" },
    );
    if (!ok) return;
    busy.set(true);
    try {
      if (rec?.id) ejectBySourceId(rec.id); // drop the mounted volume first
      await moveToTrash(`${DISCS_DIR}/${pkg.isoName}`);
      status.set(`${pkg.title} removed.`);
    } catch (err) {
      status.set(`Couldn't remove ${pkg.title}: ${(err as Error).message}`);
    } finally {
      busy.set(false);
      void refresh();
    }
  }

  // Square base.css-look buttons (the classic rows used bare <button>s).
  function actionBtn(label: string, onClick: () => void, danger = false): Button {
    return new Button(label)
      .rounded(0)
      .minW(64)
      .padX(10)
      .padY(3)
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
    return new Box()
      .flexRow()
      .gap(10)
      .padY(8)
      .padX(10)
      .border(fg(0.18))
      .bg(bgInput())
      .child(
        new Box()
          .w(28)
          .h(28)
          .flexNone()
          .child(new Glyph(pkg.icon || "px-cd")),
      )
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
      )
      .child(actions);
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
