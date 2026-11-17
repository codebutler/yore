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
  const isDestroying = () => record.destroying;
  if (!win || isDestroying() || host.isMaximized(win) || host.isResizing(win)) return;

  const framed = `${String(width)}x${String(height)}`;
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
    isDestroying() ||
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

/** What `shellResizedBody` reads off a surface record. */
export interface WaylandReframeRecord<
  WindowIdentity extends object,
> extends WaylandBodySizeRecord<WindowIdentity> {
  /** The size of the guest's last committed buffer, which the body is framed to. */
  _bufW?: number;
  _bufH?: number;
}

/**
 * The size a guest should relayout at after its window body was resized by
 * someone other than the guest, or null when nothing needs saying.
 *
 * The body follows the guest's buffer on its own (`applyWaylandBodySize`), so a
 * body that no longer matches the buffer was resized by the shell: a program's
 * `setGeometry`, a snap, a tile, the desktop's maximize or restore. Unless the
 * guest hears the new size, the renderer stretches the stale buffer to fit. The
 * guest owns the size before its first buffer and while one of our own
 * body-size requests is applying; an interactive resize configures every frame
 * on its own. None of those answer.
 */
export function shellResizedBody<WindowIdentity extends object>(
  record: WaylandReframeRecord<WindowIdentity>,
  body: { readonly width: number; readonly height: number },
  host: Pick<WaylandBodySizeHost<WindowIdentity>, "isResizing">,
): { width: number; height: number } | null {
  const win = record.win;
  if (!win || record.destroying || record._bodySizeRequest) return null;
  if (record._bufW === undefined || record._bufH === undefined) return null;
  if (host.isResizing(win)) return null;
  const width = Math.round(body.width);
  const height = Math.round(body.height);
  if (width < 1 || height < 1) return null;
  if (width === record._bufW && height === record._bufH) return null;
  return { width, height };
}
