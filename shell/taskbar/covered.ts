// Whether the active window covers the whole screen the taskbar is on, which
// then steps under it. A host whose windows can (a film, a game) says so.
import { signal } from "../../sdk/std/signal.ts";

export const taskbarCovered = signal(false);
