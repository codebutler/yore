// rootless-create-filter.ts — pure policy for which guest CREATE frames become
// host yore-windows. DOM-free; bun-tested. Used by rootless-host (and mirrors
// the guest winepc.drv CreateWindow skip rules).

const WS_CHILD = 0x40000000;
const WS_CAPTION = 0x00c00000;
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
  if (msg.w <= 1 && msg.h <= 1) return false;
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
