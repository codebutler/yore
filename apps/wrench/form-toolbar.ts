// The designer's picture of a form's toolbar, and the model the Customize
// sheet arranges it through — pure, bun-tested.
//
// A form's toolbar is its default arrangement: command names, "separator",
// "space" and "flexible-space". The preview draws it as the real window will
// (the strip between the titlebar and the form), and the same Customize
// Toolbar sheet a window opens for its own toolbar edits it over the form's
// model: every change is `store.setToolbar`, so one edit is one History step
// ("Toolbar"), and Reset goes back to an empty toolbar.

import type { WindowFrameToolbar, WindowFrameToolbarEntry } from "../../sdk/gui/tools.ts";
import type {
  ToolbarCustomizerChange,
  ToolbarCustomizerModel,
  ToolbarOffer,
} from "../../sdk/system/windows/toolbar.ts";
import { computed, root } from "../../sdk/std/signal.ts";
import type { CommandSpec, WindowDoc } from "../../sdk/wren/runtime/form-model.ts";
import { DEFAULT_FORM_TOOLBAR } from "../../sdk/wren/runtime/form-model.ts";
import type { WrenchStore } from "./store.ts";

/** The toolbar the form's frame preview draws: each entry resolved against the
 *  form's commands (a name that is no command is left out, as a real window
 *  leaves out an id it has no command for). */
export function previewToolbar(doc: WindowDoc): WindowFrameToolbar {
  const byName = new Map(doc.commands.map((command) => [command.name, command]));
  const entries: WindowFrameToolbarEntry[] = [];
  for (const name of doc.toolbar.entries) {
    if (name === "separator" || name === "space" || name === "flexible-space") {
      entries.push({ label: "", icon: null, kind: name });
      continue;
    }
    const command = byName.get(name);
    if (command) entries.push({ label: command.text, icon: command.icon, kind: "command" });
  }
  return { entries, labels: doc.toolbar.labels };
}

function offerOf(command: CommandSpec): ToolbarOffer {
  return {
    id: command.name,
    label: command.text,
    icon: command.icon,
    group: command.group || "Commands",
  };
}

/** A model for the Customize Toolbar sheet, and the end of its signals. */
export interface FormToolbarModel extends ToolbarCustomizerModel {
  /** Ends the model's signals (the sheet has closed). */
  dispose(): void;
}

/** What the Customize Toolbar sheet arranges for a form: its commands to
 *  place, its toolbar now, and `store.setToolbar` for every edit. A refused
 *  edit (a bad name, the form is read-only or a program is running) is
 *  reported to `onRejected` with the reason, and changes nothing. The model's
 *  signals live until `dispose()`: call it when the sheet closes. */
export function formToolbarModel(
  store: Pick<WrenchStore, "commands" | "toolbar" | "setToolbar">,
  onRejected: (message: string) => void,
): FormToolbarModel {
  return root((dispose) => ({
    items: computed(() =>
      store.commands
        .get()
        .filter((command) => command.text !== "")
        .map(offerOf),
    ),
    entries: computed(() => store.toolbar.get().entries),
    labels: computed(() => store.toolbar.get().labels),
    defaults: DEFAULT_FORM_TOOLBAR,
    dispose,
    onChange(change: ToolbarCustomizerChange) {
      const now = store.toolbar.get();
      // A form's toolbar is always there: "hidden" is the user's, not the designer's.
      const next = { entries: change.entries ?? now.entries, labels: change.labels ?? now.labels };
      try {
        if (store.setToolbar(next)) return;
      } catch (error) {
        onRejected((error as Error).message);
        return;
      }
      // false is "nothing to change" or a refusal; only the refusal is news.
      const same =
        next.labels === now.labels &&
        next.entries.length === now.entries.length &&
        next.entries.every((entry, i) => entry === now.entries[i]);
      if (!same) onRejected(REFUSED);
    },
  }));
}

/** Said when the store will not take an edit that changes the toolbar. */
const REFUSED =
  "The form's toolbar can't be changed now (it is read-only, or its program is running).";
