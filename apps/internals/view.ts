// view.ts — Internals' top-level shell: the 7-tab strip + the active tab's
// content. Each tab is built fresh on switch (`bindWidget`) and disposed on
// the NEXT switch (or window close) — background tabs stop polling and
// unsubscribe the moment they're not visible, matching the classic app's
// explicit mount/unmount tab controllers.

import { signal, foregroundColor as fg, type Window, Segmented } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { hasSystemProcesses } from "../../sdk/system/processes.ts";
import { buildProcessesTab } from "./view-processes.ts";
import { buildSystemProcessesTab } from "./view-system-processes.ts";
import { buildPerformanceTab } from "./view-performance.ts";
import { buildVfsTab } from "./view-vfs.ts";
import { buildBusTab } from "./view-bus.ts";
import { buildNetworkTab } from "./view-network.ts";
import { buildCatalogTab } from "./view-catalog.ts";
import { buildRegistryTab } from "./view-registry.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

const TABS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "processes", label: "Processes" },
  { value: "performance", label: "Performance" },
  { value: "vfs", label: "File System" },
  { value: "bus", label: "Bus" },
  { value: "network", label: "YoreNet" },
  { value: "catalog", label: "Catalog" },
  { value: "registry", label: "Registry" },
];

export interface InternalsView {
  dispose(): void;
}

export function buildInternalsView(window: Window): InternalsView {
  const { dispose } = mountView(window, internalsView);
  return { dispose };
}

function internalsView(cx: ViewCx): { root: Window } {
  const activeTab = signal("processes");
  const tabs = new Segmented(TABS as Array<{ value: string; label: string }>, { variant: "strip" })
    .bindValue(activeTab)
    .onChange((value) => {
      activeTab.set(value);
    });

  // .mon-tab-body
  const body = bindWidget(() => buildTab(activeTab.get(), cx.window))
    .flexCol()
    .grow()
    .minH(0);

  // .mon-body (fill + fg-.9; VT323 inherits through the shadow boundary).
  const win = cx.window;
  win.fill().foreground(fg(0.9)).child(tabs).child(body);
  return { root: win };
}

function buildTab(id: string, win: Window) {
  switch (id) {
    case "performance":
      return buildPerformanceTab();
    case "vfs":
      return buildVfsTab();
    case "bus":
      return buildBusTab();
    case "network":
      return buildNetworkTab();
    case "catalog":
      return buildCatalogTab();
    case "registry":
      return buildRegistryTab(win);
    default:
      return hasSystemProcesses() ? buildSystemProcessesTab() : buildProcessesTab();
  }
}
