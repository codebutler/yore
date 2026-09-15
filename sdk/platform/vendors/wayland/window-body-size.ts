export interface WaylandBodySizeRecord<WindowIdentity extends object> {
  win: WindowIdentity | null;
  destroying?: boolean;
  _framedSize?: { readonly win: WindowIdentity; readonly framed: string };
  _bodySizeRequest?: object;
}

export interface WaylandBodySizeHost<WindowIdentity extends object> {
  readonly setBodySize: (window: WindowIdentity, width: number, height: number) => boolean;
  readonly isMaximized: (window: WindowIdentity) => boolean;
  readonly isResizing: (window: WindowIdentity) => boolean;
}

/** Apply a guest body size without retaining failed or stale success. */
export function applyWaylandBodySize<WindowIdentity extends object>(
  record: WaylandBodySizeRecord<WindowIdentity>,
  width: number,
  height: number,
  host: WaylandBodySizeHost<WindowIdentity>,
): void {
  const win = record.win;
  if (!win || record.destroying || host.isMaximized(win) || host.isResizing(win)) return;

  const framed = `${width}x${height}`;
  if (
    record._framedSize?.win === win &&
    record._framedSize.framed === framed &&
    !record._bodySizeRequest
  )
    return;
  const request = {};
  record._framedSize = undefined;
  record._bodySizeRequest = request;
  let accepted: boolean;
  try {
    accepted = host.setBodySize(win, width, height);
  } catch (error) {
    if (record._bodySizeRequest === request) record._bodySizeRequest = undefined;
    throw error;
  }
  if (!accepted) {
    if (record._bodySizeRequest === request) record._bodySizeRequest = undefined;
    return;
  }

  // A synchronous renderer callback may destroy/remap the surface or apply a
  // newer buffer before setBodySize returns. Only the unchanged call owns this
  // dedup value.
  const stale =
    record.destroying ||
    record.win !== win ||
    record._bodySizeRequest !== request ||
    host.isMaximized(win) ||
    host.isResizing(win);
  if (stale) {
    if (record._bodySizeRequest === request) {
      record._bodySizeRequest = undefined;
      record._framedSize = undefined;
    }
    return;
  }
  record._framedSize = { win, framed };
  record._bodySizeRequest = undefined;
}
