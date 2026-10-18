// Long-press → synthetic contextmenu. Touch right-click without
// platform-specific gestures: pointerdown with type==='touch' starts a
// timer; if the finger stays put for HOLD_MS without lifting or
// scrolling, we dispatch a `contextmenu` PointerEvent at the same target
// + coordinates. Existing contextmenu listeners (desktop, taskbar, icon
// tiles, file grids) fire from the synthetic event with no changes.
//
// Self-installs only when isTouch() (phones and tablets). On desktop the
// import is a no-op.

import { isTouch } from "../sdk/system/environment/internal/mobile.ts";
import { installLongPressContextMenu } from "../sdk/platform/browser-long-press.ts";

if (isTouch()) installLongPressContextMenu();
