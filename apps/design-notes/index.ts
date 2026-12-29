// Design Notes — lifecycle only. Opening it is what turns the key on for this
// computer. The notes and the export are sdk/system/design-notes.ts; the mode
// that takes them is the shell's (shell/design-notes/).

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { enableDesignNotes } from "../../sdk/system/design-notes.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildDesignNotesView, type DesignNotesView } from "./view.ts";

export function create(context: AppFactoryContext) {
  enableDesignNotes();
  return toolkitApp<DesignNotesView>(
    context,
    {
      app: "design-notes",
      title: "Design Notes",
      singleton: true,
      minimized: true,
      width: 760,
      height: 520,
      minWidth: 420,
      minHeight: 300,
    },
    (window) => buildDesignNotesView(window),
    {
      onQuit: async (view) => {
        await view.settled();
        view.dispose();
      },
    },
  );
}
