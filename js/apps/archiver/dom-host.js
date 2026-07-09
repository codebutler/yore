// Archiver's DOM-side orchestration — the toolkit port's counterpart to the
// classic index.js's create()/wireUp split. Owns the one
// mountToolkitInstanceWindow call per opened archive (instanceKey = the
// archive file's inode id, so re-opening the same archive reuses its window
// — exactly the classic `instanceKey` contract; a bare Start-menu launch
// gets a fresh, never-repeated key so it always opens a new window) and the
// `<cb-table>` stylesheet DataTable needs adopted. Everything else — open/
// navigate/extract/preview state — lives in store.ts/view.ts (DOM-free).

import { importCss } from "../../css-import.js";
// DataTable wraps the shared <cb-table> component, which isn't
// self-contained (see its doc comment in sdk/gui/toolkit.ts) — the
// consuming app must adopt its stylesheet itself.
const tableSheet = importCss(import.meta.url, "../../../css/cb-table.css");

import { mountToolkitInstanceWindow } from "../../gui-app.ts";
import { appWindows } from "../../app-registry.js";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { activateWindow } from "../../window-manager/index.js";
import { on } from "../../bus.js";
import { stat as vfsStat } from "../../vfs/index.js";
import { createArchiverStore } from "./store.ts";
import { buildArchiverView } from "./view.ts";

let bareLaunchCounter = 0;

// Open `path` (a VFS path to an archive file) in Archiver, or a bare empty
// window when `path` is omitted (Start-menu launch — matches the classic's
// "no path" contract). Re-uses an existing window for the same archive
// file (matched by inode via mountWindow's own instanceKey cache).
export async function openArchiver(path) {
  let instanceKey;
  if (path) {
    const entry = await vfsStat(path).catch(() => null);
    instanceKey = `arc:${entry ? entry.id : path}`;
  } else {
    instanceKey = `arc:bare:${Date.now()}:${++bareLaunchCounter}`;
  }

  // NOTE: ToolkitInstanceWindowOpts has no minWidth/minHeight (unlike
  // ToolkitWindowOpts) — a small parity gap vs. the classic's 380×240
  // floor; the window is resizable smaller than before until the toolkit
  // bridge grows that field.
  const { win, value: store } = await mountToolkitInstanceWindow(
    {
      app: "archiver",
      instanceKey,
      title: "Archiver",
      width: 660,
      height: 480,
      styles: [tableSheet],
    },
    (chrome) => {
      const s = createArchiverStore();
      s.setOnTitle((name) => chrome.setTitle(name));
      buildArchiverView(chrome, s);
      return s;
    },
  );

  // Lifecycle: the × destroys the window by default — free the archive
  // handle + any preview blob URL just before it goes. TOPIC_BEFORE_CLOSE
  // only fires when the close actually proceeds, so this won't run on a
  // cancelled close. mountWindow's instanceKey cache runs the build
  // callback (and therefore this subscription) only on the window's FIRST
  // mount, so a cache-hit re-open doesn't double-subscribe.
  /** @type {any} */
  const winAny = win;
  if (!winAny._arcCloseWired) {
    winAny._arcCloseWired = true;
    const offClose = on(TOPIC_BEFORE_CLOSE, (w) => {
      if (w !== win) return;
      store.dispose();
      offClose();
    });
  }

  showWindowGroup(win);
  if (path) await store.loadArchive(path);
  activateWindow(win);
  return win;
}

function findVisibleWin() {
  return appWindows("archiver").find((w) => !w.classList.contains("minimized")) || null;
}

export function hide() {
  const w = findVisibleWin();
  if (w) hideWindowGroup(w);
}

export function isVisible() {
  return !!findVisibleWin();
}
