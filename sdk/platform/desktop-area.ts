// The desktop's work area, and a window's normal frame — a late-bound slot.
//
// A window a toolkit widget opens or remembers (DocumentLayout's torn-off
// editor windows) must land clear of the taskbar, and a maximized or snapped
// window must be remembered at the frame it returns to, not the one it fills.
// Both are the window system's knowledge, two tiers above the toolkit, so the
// shell installs them here once the window system exists (the
// `installWindowStack` pattern). The contract is closed: rects in client
// pixels, windows named by their frame id (as a string) — never a window or a native node.

export interface DesktopRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface DesktopArea {
  /** The screen `at` is on (the primary, when left out) less the desktop's
   *  struts (the taskbar). */
  workArea(at?: DesktopRect): DesktopRect;
  /** The frame a maximized or snapped window returns to; null when the
   *  window is in its normal frame already (or is unknown). */
  normalFrame(frameId: string): DesktopRect | null;
}

const sources: DesktopArea[] = [];

/** Install the desktop's answers; the returned function removes them again. */
export function installDesktopArea(source: DesktopArea): () => void {
  sources.push(source);
  return () => {
    const index = sources.lastIndexOf(source);
    if (index >= 0) sources.splice(index, 1);
  };
}

/** The work area, or null when no desktop is installed (a headless host). */
export function desktopWorkArea(at?: DesktopRect): DesktopRect | null {
  return sources[sources.length - 1]?.workArea(at) ?? null;
}

/** A window's normal frame when it is maximized or snapped; null otherwise. */
export function normalFrameOf(frameId: string): DesktopRect | null {
  return sources[sources.length - 1]?.normalFrame(frameId) ?? null;
}

const covers = new Set<object>();

/** Something lies over the taskbar and its whole screen (a film, a game, a
 *  presentation), until the returned function is called. */
export function coverTaskbar(): () => void {
  const cover = {};
  covers.add(cover);
  return () => void covers.delete(cover);
}

export const taskbarIsCovered = (): boolean => covers.size > 0;
