// Browser window layout visibility. The markers remain the state observed by
// the window manager and compositor; this is their one DOM display projection.

export type WindowDisplay = "flex" | "none";

export function windowDisplay(
  minimized: boolean,
  offDesktop: boolean,
  hostLive: boolean,
): WindowDisplay {
  // A minimized window held for a taskbar preview must keep a box to rasterize.
  // Workspace parking alone never grants a live preview.
  return (!minimized && !offDesktop) || (minimized && hostLive) ? "flex" : "none";
}

export function syncWindowDisplay(element: HTMLElement): WindowDisplay {
  const classes = element.classList;
  const display = windowDisplay(
    classes.contains("minimized"),
    classes.contains("yore-ws-hidden"),
    classes.contains("yore-host-live"),
  );
  // The compositor observes `style`; repeating a no-op write could trigger a
  // mutation → paint → mutation loop in html-in-canvas hosts.
  if (element.style.display !== display) element.style.display = display;
  return display;
}
