// A hosted frame stays opaque for drawElementImage's raster cache. Its live
// DOM view needs the same presence alpha that the compositor uses for the
// screen blit. The optional --yore-win-alpha pin takes precedence over the
// frame's presence alpha, as it does in the compositor.
export const HOSTED_WINDOW_FILTER = "opacity(var(--yore-win-alpha, var(--yore-presence-alpha, 1)))";

/** Project the host-only raster filter from the frame's semantic state. */
export function syncHostedWindowFilter(
  element: HTMLElement,
  visible: boolean,
  dialog: boolean,
): void {
  const filter = visible && !dialog ? HOSTED_WINDOW_FILTER : "";
  // The compositor observes style mutations. Avoid a paint -> mutation ->
  // paint cycle when the projection is already current. Clearing the host
  // projection must not erase a different filter authored on the frame.
  if (filter && element.style.filter !== filter) element.style.filter = filter;
  else if (!filter && element.style.filter === HOSTED_WINDOW_FILTER) element.style.filter = "";
}
