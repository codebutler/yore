// rootless-create-filter.ts — pure policy for which guest CREATE frames become
// host yore-windows. DOM-free; bun-tested. Used by rootless-host (and mirrors
// the guest wineyore.drv CreateWindow skip rules).

const WS_CHILD = 0x40000000;
const WS_CAPTION = 0x00c00000;
const WS_POPUP = 0x80000000;
const WS_EX_TOOLWINDOW = 0x00000080;
const WS_EX_NOACTIVATE = 0x08000000;

export interface CreateFilterInput {
  style: number;
  exstyle: number;
  w: number;
  h: number;
  title?: string;
}

/** Whether a CREATE should ever become a host view (after first FLUSH). */
export function acceptGuestCreate(msg: CreateFilterInput): boolean {
  if ((msg.style & WS_CHILD) !== 0) return false;
  // NOTE: an exactly-zero CREATE is NOT junk. Wine builds menu popups (class
  // #32768) with NtUserCreateWindowEx(…, WS_POPUP, 0, 0, 0, 0, …) and only
  // sizes them when the menu is tracked, so dropping 0×0 here silently ate
  // every menu in every guest — the host never learned the hwnd existed, and
  // the later POS carrying its real geometry had nothing to attach to.
  // Materialization is already deferred to the first SURFACE_FLUSH, so an
  // hwnd that never paints still costs nothing.
  //
  // Every OTHER degenerate shape stays rejected, including a single collapsed
  // axis (1×0, 0×1) and negatives: materialize() substitutes DEFAULT_W/H for a
  // non-positive dimension, so letting one through would inflate a 1px spacer
  // into a 320×240 window with a taskbar button if it ever painted.
  const zeroSized = msg.w === 0 && msg.h === 0;
  if (!zeroSized && (msg.w <= 1 || msg.h <= 1)) return false;
  // Tiny untitled tool windows (IME / tip / OLE) — white ghosts if materialized.
  if (
    (msg.exstyle & WS_EX_TOOLWINDOW) !== 0 &&
    (msg.style & WS_CAPTION) === 0 &&
    msg.w < 200 &&
    msg.h < 200 &&
    !(msg.title || "").trim()
  ) {
    return false;
  }
  if ((msg.exstyle & WS_EX_NOACTIVATE) !== 0 && msg.w < 64 && msg.h < 64) return false;
  return true;
}

/**
 * Win32's own taskbar rule, applied to guest windows: a captioned top-level
 * (mIRC's main window, its About dialog) gets a taskbar button; a bare WS_POPUP
 * with no caption — a menu, a tooltip, a drop-down — does not, nor does a tool
 * window or a no-activate helper. Those still become real windows; they just
 * don't flash a throwaway button into the taskbar next to the real ones.
 */
export function isTransientPopup(style: number, exstyle: number): boolean {
  if ((exstyle & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)) !== 0) return true;
  return (style & WS_POPUP) !== 0 && (style & WS_CAPTION) === 0;
}
