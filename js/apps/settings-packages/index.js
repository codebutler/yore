// Add/Remove Programs — the disc-package control panel (issue #288). Lists
// every package in the catalog with its install status, size, version, and
// owning app, and offers Install / Update / Uninstall. Install + Update run
// the shared Setup wizard via ensureDisc(); Uninstall ejects the mounted
// volume and moves the .iso to the Trash (the same effect as deleting it in
// Filer — /Home/Library/Discs is a user-writable carve-out). The `linux` guest
// image is an ordinary channel row here (registry.js `linux`), owned by the
// Linux app — no special-casing.

import { mountWindow } from "../../app-mount.js";
import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { listPackages } from "../../packages/registry.js";
import { resolvePackageEntry } from "../../packages/channel.js";
import { ensureDisc, CancelError } from "../../packages/install.js";
import { ownerOfPackage, APPS } from "../../app-registry.js";
import { stat, moveToTrash } from "../../vfs/index.js";
import { ejectBySourceId } from "../../vfs/iso-mount.js";
import { paintGlyph } from "../../icon-glyph.js";
import { confirmDialog } from "../../dialog.js";

const DISCS_DIR = "/Home/Library/Discs";

function fmtSize(bytes) {
  if (!bytes) return "";
  return bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : `${Math.round(bytes / 1e6)} MB`;
}

// Channel versions are small ints for the in-repo discs and a 64-hex content
// hash for the linux guest image; truncate the long hashes so the row stays
// readable.
function fmtVersion(v) {
  if (v === undefined || v === null || v === "") return "";
  const s = String(v);
  return s.length > 16 ? `${s.slice(0, 12)}…` : s;
}

// Resolve a package's install state by stat-ing its .iso record.
async function pkgStatus(pkg) {
  const rec = await stat(`${DISCS_DIR}/${pkg.isoName}`);
  if (!rec) return { state: "missing", rec: null };
  return { state: rec.pkgVersion === pkg.version ? "current" : "stale", rec };
}

export function create() {
  let win = null;
  let busy = false;

  function isVisible() {
    return !!(win && win.isConnected && !win.classList.contains("minimized"));
  }

  async function show() {
    await mountWindow({
      app: "settings-packages",
      title: "Add/Remove Programs",
      singleton: true,
      minimized: true,
      width: 460,
      height: 420,
      styles: [styleSheet],
      body: buildBody,
      setup: (w) => {
        win = w;
      },
    });
    showWindowGroup(win);
    refresh();
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }
  function onQuit() {
    win = null;
  }

  function buildBody() {
    const root = document.createElement("div");
    root.className = "pkg-body";

    const intro = document.createElement("div");
    intro.className = "pkg-intro";
    intro.textContent =
      "Currently available packages. Install a package to download and mount it; remove one to free its storage.";
    root.appendChild(intro);

    const list = document.createElement("div");
    list.className = "pkg-list";
    list.id = "pkg-list";
    root.appendChild(list);

    const bar = document.createElement("cb-statusbar");
    bar.className = "pkg-statusbar";
    bar.id = "pkg-status";
    root.appendChild(bar);

    return root;
  }

  function setStatus(text) {
    const bar = win?.$root?.querySelector("#pkg-status");
    if (bar) bar.textContent = text;
  }

  function ownerLabel(pkgId) {
    const owner = ownerOfPackage(pkgId);
    return owner ? APPS[owner]?.label || owner : "—";
  }

  async function refresh() {
    if (!win) return;
    const root = /** @type {any} */ (win.$root);
    const list = root.querySelector("#pkg-list");
    if (!list) return;

    // Resolve channel packages (omnia, linux) to their live version/size from
    // latest.json so "Update available" + the size are accurate (#297);
    // non-channel rows pass through. Offline falls back to the installed/seed.
    const pkgs = await Promise.all(
      listPackages().map((p) => (p.channel ? resolvePackageEntry(p.pkgId, { stat }) : p)),
    );
    const statuses = await Promise.all(pkgs.map(pkgStatus));

    list.textContent = "";
    let installed = 0;
    pkgs.forEach((pkg, i) => {
      const { state, rec } = statuses[i];
      if (state !== "missing") installed++;
      list.appendChild(buildRow(pkg, state, rec));
    });
    setStatus(`${pkgs.length} package${pkgs.length === 1 ? "" : "s"} · ${installed} installed`);
  }

  function buildRow(pkg, state, rec) {
    const row = document.createElement("div");
    row.className = "pkg-row";
    row.dataset.pkg = pkg.pkgId;

    const icon = document.createElement("span");
    icon.className = "pkg-icon";
    paintGlyph(icon, pkg.icon || "px-cd");
    row.appendChild(icon);

    const info = document.createElement("div");
    info.className = "pkg-info";
    const title = document.createElement("div");
    title.className = "pkg-title";
    title.textContent = pkg.title;
    const meta = document.createElement("div");
    meta.className = "pkg-meta";
    const statusText =
      state === "current" ? "Installed" : state === "stale" ? "Update available" : "Not installed";
    // Surface the INSTALLED version when present (the recorded pkgVersion) so the
    // currently-downloaded build is visible — the linux channel especially, whose
    // version is the image content hash.
    const installedVer =
      state !== "missing" && rec?.pkgVersion ? ` · v${fmtVersion(rec.pkgVersion)}` : "";
    meta.textContent = `${ownerLabel(pkg.pkgId)} · ${fmtSize(pkg.bytes)} · ${statusText}${installedVer}`;
    info.append(title, meta);
    row.appendChild(info);

    const actions = document.createElement("div");
    actions.className = "pkg-actions";
    if (state === "missing") {
      actions.appendChild(actionBtn("Install", () => doInstall(pkg)));
    } else {
      if (state === "stale") actions.appendChild(actionBtn("Update", () => doInstall(pkg)));
      actions.appendChild(actionBtn("Remove", () => doUninstall(pkg, rec), "pkg-btn-danger"));
    }
    row.appendChild(actions);
    return row;
  }

  function actionBtn(label, onClick, extraClass) {
    const b = document.createElement("button");
    b.className = "pkg-btn" + (extraClass ? ` ${extraClass}` : "");
    b.textContent = label;
    b.disabled = busy;
    b.addEventListener("click", onClick);
    return b;
  }

  async function doInstall(pkg) {
    if (busy) return;
    busy = true;
    refresh();
    try {
      await ensureDisc(pkg.pkgId);
    } catch (err) {
      // A user cancel is expected; surface anything else.
      if (!(err instanceof CancelError)) setStatus(`Couldn't install ${pkg.title}: ${err.message}`);
    } finally {
      busy = false;
      refresh();
    }
  }

  async function doUninstall(pkg, rec) {
    if (busy) return;
    const ok = await confirmDialog(
      `Remove ${pkg.title}? Its ${fmtSize(pkg.bytes)} disc image will be moved to the Trash.`,
      { title: "Remove Package", okLabel: "Remove", cancelLabel: "Cancel" },
    );
    if (!ok) return;
    busy = true;
    refresh();
    try {
      if (rec?.id) ejectBySourceId(rec.id); // drop the mounted volume first
      await moveToTrash(`${DISCS_DIR}/${pkg.isoName}`);
      setStatus(`${pkg.title} removed.`);
    } catch (err) {
      setStatus(`Couldn't remove ${pkg.title}: ${err.message}`);
    } finally {
      busy = false;
      refresh();
    }
  }

  return { show, hide, isVisible, onQuit };
}
