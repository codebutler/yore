// Tasks — a to-do list with optional due dates and a reminder tray badge.
// The UI is built on the sdk/gui toolkit (./view.ts); the model (store.js /
// dates.js) and the tray (tray.js) are unchanged. Single window (singleton);
// tasks persist as one JSON record per task in the VFS (see store.js).

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { toggleAppVisibility, appWindows } from "../../app-registry.js";
import { windowChrome } from "../../gui-app.ts";
import { loadAll, getAllSync, getTask, createTask, setDone } from "./store.js";
import { ensureTray } from "./tray.js";
import { buildTasksView, type TasksView } from "./view.ts";

interface CbWin {
  setTitle(title: string): void;
  setKeyHandler(fn: (e: KeyboardEvent) => boolean | void): void;
  isConnected: boolean;
  classList: DOMTokenList;
  dataset: DOMStringMap;
}

export function create() {
  let mainWin: CbWin | null = null;
  let view: TasksView | null = null;

  function isVisible(): boolean {
    if (!mainWin || !mainWin.isConnected) return false;
    return !mainWin.classList.contains("minimized") && !mainWin.dataset.closed;
  }

  async function show(): Promise<void> {
    await mountWindow({
      app: "tasks",
      singleton: true,
      title: "Tasks",
      label: "Tasks",
      minimized: true,
      width: 380,
      height: 480,
      minWidth: 300,
      minHeight: 260,
      onClose: hide, // tray-resident: × hides so reminders keep firing
      body: () => {
        const mount = document.createElement("div");
        mount.className = "tasks-mount";
        mount.style.cssText = "width:100%;height:100%;min-width:0;min-height:0;";
        return mount;
      },
      setup(win: CbWin, root: ParentNode) {
        mainWin = win;
        const mount = root.querySelector(".tasks-mount");
        if (!(mount instanceof HTMLElement)) return;
        view?.dispose();
        view = buildTasksView(windowChrome(win, mount), win);
      },
    });
    ensureTray({ onClick: () => toggleAppVisibility("tasks") });
    if (mainWin) showWindowGroup(mainWin);
    await loadAll();
    view?.focusInput();
  }

  function hide(): void {
    for (const w of appWindows("tasks")) hideWindowGroup(w);
  }

  function onQuit(): void {
    view?.dispose();
    view = null;
    mainWin = null;
  }

  // ── Scripting verbs (manifest `verbs:`) — store-backed, work headless. ──
  async function add(args: { title: string; due?: string }): Promise<string> {
    await loadAll();
    const task = await createTask({ text: args.title, due: args.due ?? null });
    return task.id;
  }
  async function complete({ id }: { id: string }): Promise<void> {
    await loadAll();
    if (!getTask(id)) {
      const err = new Error(`unknown task id "${id}"`);
      (err as Error & { code?: string }).code = "BAD_ARGS";
      throw err;
    }
    await setDone(id, true);
  }
  async function pending(): Promise<Array<{ id: string; title: string; due: string | null }>> {
    await loadAll();
    return getAllSync()
      .filter((t: { done?: boolean }) => !t.done)
      .map((t: { id: string; text: string; due?: string | null }) => ({
        id: t.id,
        title: t.text,
        due: t.due ?? null,
      }));
  }

  return { show, hide, isVisible, onQuit, add, complete, pending };
}
