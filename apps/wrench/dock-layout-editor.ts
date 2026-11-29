// Wrench's editor for a DockLayout control's Default Layout: the same
// DockLayout, live, with a placeholder for each panel the Panels row names.
// The user arranges it with the layout's own gestures — drag a panel's
// header to the guide compass, tab panels together, pin one to an edge,
// close one, drag a divider — and OK stores the arrangement as text. The
// draft stays in the dialog; the form store records OK as one undo step.

import { Box, Button, Text, foregroundColor, type Window } from "../../sdk/gui/toolkit.ts";
import { StatusBar } from "../../sdk/gui/bars.ts";
import { DockLayout, dockCenter, dockLayout } from "../../sdk/gui/tools.ts";
import { customDialog } from "../../sdk/system/dialog.ts";

/** The DockLayout row that names its panels (`panelNames`, one per line). */
export const DOCK_PANELS_KEY = "panelNames";

/** The panel ids a Panels row's value names (one per line). */
export function panelIdsOf(panels: string): string[] {
  return [...new Set(panels.split("\n").map((line) => line.trim()))].filter(Boolean);
}

/** A panel's stand-in while the layout is arranged: its name, centred. */
function placeholder(label: string): Box {
  return new Box()
    .flexCol()
    .items("center")
    .justify("center")
    .grow()
    .minH(0)
    .child(new Text(label).foreground(foregroundColor(0.55)));
}

/**
 * Lets the user arrange `panels` and resolves to the arrangement as text
 * (`""` for the layout's own default), or null when nothing changed or the
 * user cancelled.
 */
export async function editDockLayout(
  name: string,
  panels: readonly string[],
  current: string,
  parent: Window,
): Promise<string | null> {
  const dock = new DockLayout().empty("Add panels in the Panels row first.");
  for (const id of panels) dock.panel({ id, title: id, content: placeholder(id) });
  dock.center(placeholder("Center")).startupLayout(current).grow().minH(0).minW(0);

  // Reset returns to the layout a DockLayout makes when it is given none.
  // While nothing has moved since, OK stores that as "" (the default).
  let resetText: string | null = null;
  const readResetText = () => resetText;
  // The body is disposed when the dialog settles: keep the text as it goes.
  const opened = dock.layoutText();
  let text = opened;
  dock.onLayoutChange(() => (text = dock.layoutText()));
  const reset = new Button("Reset").tooltip("Use the default arrangement").onClick(() => {
    dock.defaultLayout(dockLayout(dockCenter())).reset();
    resetText = text = dock.layoutText();
  });
  const status = new StatusBar()
    .flexRow()
    .items("center")
    .gap(8)
    .children([
      new Text("Drag a panel's header to dock it; use its pushpin to auto-hide it.").grow(),
      reset,
      dock.panelsButton(),
    ]);
  const body = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .border(foregroundColor(0.22))
    .children([dock, status]);

  const dialog = customDialog({
    title: `${name} — Default Layout`,
    body,
    growBody: true,
    resize: { width: 680, height: 500, minWidth: 440, minHeight: 340 },
    parent,
  });
  if ((await dialog.result()) !== true) return null;
  const resetValue = readResetText();
  const next = resetValue !== null && text === resetValue ? "" : text;
  return next === current || (next === text && text === opened) ? null : next;
}
