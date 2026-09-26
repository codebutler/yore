// Tasks — a to-do list with optional due dates and a reminder tray badge.
// The UI is built on the sdk/gui toolkit (./view.ts); the model (store.js /
// dates.js) and the tray (tray.js) are unchanged. Single window (singleton),
// tray-resident (× hides so reminders keep firing). This file is DOM-free —
// windowing goes through toolkitApp, the rest through the store (see the
// no-DOM gate, tsconfig.nodom.json).

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { toggleAppVisibility } from "../../sdk/system/apps.ts";
import { loadAll, getAllSync, getTask, createTask, setDone } from "./store.ts";
import { ensureTray } from "./tray.ts";
import { buildTasksView, type TasksView } from "./view.ts";
import { YoreError } from "../../sdk/std/errors.ts";

export function create(context: AppFactoryContext) {
  const win = toolkitApp<TasksView>(
    context,
    {
      app: "tasks",
      title: "Tasks",
      label: "Tasks",
      singleton: true,
      minimized: true,
      width: 380,
      height: 480,
      minWidth: 300,
      minHeight: 260,
      hideOnClose: true, // tray-resident: × hides so reminders keep firing
    },
    (window) => buildTasksView(window),
    {
      async onShow(view) {
        ensureTray({ onClick: () => toggleAppVisibility("tasks") });
        await loadAll();
        view.focusInput();
      },
      onQuit: (view) => view.dispose(),
    },
  );

  // ── Scripting verbs (manifest `verbs:`) — store-backed, work headless. ──
  async function add(args: { title: string; due?: string }): Promise<string> {
    await loadAll();
    const task = await createTask({ text: args.title, due: args.due ?? null });
    return task.id;
  }
  async function complete({ id }: { id: string }): Promise<void> {
    await loadAll();
    if (!getTask(id)) {
      throw new YoreError(`Unknown task id "${id}"`, "BAD_ARGS");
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

  return { ...win, add, complete, pending };
}
