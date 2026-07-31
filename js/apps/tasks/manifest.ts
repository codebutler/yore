export const manifest = {
  label: "Tasks",
  kind: "app",
  category: "personal",
  icon: "px-checklist",
  description: "To-do list with due dates and reminders.",
  keywords: ["todo", "to-do", "tasks", "reminders", "checklist", "list", "chores", "errands"],
  help: "js/apps/tasks/help.md",
  module: () => import("./index.ts"),

  // Scriptable surface — see docs/cross-app-scripting.md §7. Store-backed:
  // verbs work whether or not the window is open.
  verbs: {
    add: {
      description: "Create a task. `due` is an optional YYYY-MM-DD date.",
      args: {
        title: { type: "string" },
        due: { type: "string", optional: true },
      },
      returns: { type: "string", description: "the new task id" },
    },
    complete: {
      description: "Mark a task done by id.",
      args: { id: { type: "string" } },
    },
    pending: {
      description: "Return every incomplete task as {id, title, due}.",
      args: {},
      returns: { type: "list", of: "record" },
      raises: false, // read-only query — don't raise the window (issue #440)
    },
  },

  events: {
    changed: {
      description:
        "A task was created, updated, completed, or deleted. " +
        "Payload: {kind, id?, task?} — kind is create/update/delete/clear-completed/reload.",
      payload: {
        kind: { type: "string" },
        id: { type: "string", optional: true },
        task: { type: "record", optional: true },
      },
      // Existing internal store topic (js/apps/tasks/store.js).
      topic: "yore.tasks.changed",
    },
  },
};
