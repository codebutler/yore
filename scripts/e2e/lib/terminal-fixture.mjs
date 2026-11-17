/** @import {TerminalSurface} from '../../../sdk/platform/renderer/dom/terminal-surface.ts' */
/** @import {TerminalSurfaceEvents} from '../../../sdk/platform/terminal/events.ts' */

/** Observe only events relevant to a fixture, with failures still surfaced.
 * @param {Partial<TerminalSurfaceEvents>} [observed]
 * @returns {TerminalSurfaceEvents} */
export function terminalEvents(observed = {}) {
  return {
    onSearch() {},
    onData() {},
    onResize() {},
    onReady() {},
    onError(message) {
      throw new Error(message);
    },
    onTitle() {},
    onBell() {},
    onCwd() {},
    onClipboard() {},
    onNotification() {},
    onLink() {},
    onMarks() {},
    onViewport() {},
    onKey() {
      return true;
    },
    ...observed,
  };
}

/** @param {TerminalSurface} surface */
export function terminalViewport(surface) {
  const viewport = surface.command({ type: "read-viewport" });
  if (!viewport || !("top" in viewport)) throw new Error("Terminal did not return its viewport");
  return viewport;
}
