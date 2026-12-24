// What is over the taskbar. A host whose windows can be says so.
import { signal } from "../../sdk/std/signal.ts";

/** Whether the active window covers the whole screen the taskbar is on (a film,
 *  a game). The taskbar then steps under it. */
export const taskbarCovered = signal(false);

/** Whether something outside any window lies over the taskbar, or a part of it:
 *  another program's panel or launcher. */
export const taskbarOverlaid = signal(false);
