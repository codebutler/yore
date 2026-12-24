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
import { persisted, requestPersistence } from "../../sdk/system/storage.ts";
import { itemAt } from "../../sdk/std/array.ts";
import { type ListedPackage, packageRowStatus, whileAsking } from "./status.ts";

export interface PackagesView {
  refresh(): void;
  dispose(): void;
}

function packagesView(cx: ViewCx): { root: Window } & Omit<PackagesView, "dispose"> {
  // Remove-package confirms belong to this control panel's window.
  const rows = signal<ListedPackage[]>([]);
  const busy = signal(false);
  const status = signal("");

  const protection = signal<boolean | null | undefined>(undefined);
  const requestingProtection = signal(false);
  const requestDenied = signal(false);

  async function refreshProtection(): Promise<void> {
    if (requestingProtection.get()) return;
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

  function show(loaded: ListedPackage[]): void {
    rows.set(loaded);
    const installed = loaded.filter((r) => r.state !== "missing").length;
    status.set(
      `${String(loaded.length)} package${loaded.length === 1 ? "" : "s"} · ${String(installed)} installed`,
    );
  }

  let turn = 0;
  /** Shows what is on this computer, then what the package hosts say.
   *  `said` stands in the status bar instead of the count. */
  async function refresh(said?: string): Promise<void> {
    const mine = ++turn;
    try {
      for (const offline of [true, false]) {
        const loaded = await loadPackages({ offline });
        // A later refresh shows its own.
        if (mine !== turn) return;
        show(offline ? whileAsking(loaded, rows.get()) : loaded);
        if (said) status.set(said);
      }
    } catch (error) {
      console.warn("[packages] the list could not be read:", error);
      if (mine === turn) status.set("Couldn't list the packages. Open this window again.");
    }
  }

  async function doInstall(pkg: PackageInfo): Promise<void> {
    if (busy.get()) return;
    busy.set(true);
    let failed: string | undefined;
    try {
      await installPackage(pkg.id); // a user cancel resolves quietly (false)
    } catch (err) {
      failed = `Couldn't install ${pkg.title}: ${(err as Error).message}`;
    }
    busy.set(false);
    await refresh(failed);
  }

  async function doUninstall(pkg: PackageInfo): Promise<void> {
    if (busy.get()) return;
    busy.set(true);
    let outcome: string;
    try {
      const removed = await removePackage(pkg.id, { confirm: true, parent: cx.window });
      outcome = `${pkg.title} was ${removed ? "" : "not "}removed.`;
    } catch (err) {
      outcome = `Couldn't remove ${pkg.title}: ${(err as Error).message}`;
    }
    busy.set(false);
    await refresh(outcome);
  }

  // Standard Button face; danger rows tint the label accent.
  function actionBtn(label: string, onClick: () => void, danger = false): Button {
    const button = new Button()
      .text(label)
      .bindEnabled(computed(() => !busy.get()))
      .onClick(onClick);
    return danger ? button.foreground(accent(1)) : button;
  }

  function buildRow(pkg: ListedPackage, row: ListViewRow): ListViewRow {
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
      new Box()
        .flexCol()
        .items("start")
        .gap(4)
        .padY(8)
        .padX(12)
        .borderBottom(fg(0.2))
        // Only while the browser may delete files: on a real disk, or once
        // they are protected, there is nothing to say or press.
        .bindVisible(
          computed(() => {
            const state = protection.get();
            return requestingProtection.get() || state === false || state === null;
          }),
        )
        .child(
          new Text().bindText(
            computed(() => {
              if (requestingProtection.get()) return "Asking the browser…";
              if (protection.get() === null) return "This browser can’t protect your files.";
              return requestDenied.get()
                ? "Your browser refused. It may delete your files when storage is low."
                : "The browser may delete your files when storage is low.";
            }),
          ),
        )
        .child(
          new Button()
            .text("Protect My Files")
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
              // (What a row says, so that it is drawn again when that changes.)
              detail: [pkg.state, pkg.installedVersion, pkg.version, pkg.published, pkg.checking]
                .map(String)
                .join(" "),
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
