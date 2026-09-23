// Every stdlib service generated from a binding descriptor, in load order.
// Pure (descriptors only): the snapshot gate, Help's member lists, Scribe's
// completions and the round-trip test read this list; stdlib.ts pairs each
// entry with its `.host.ts` implementation.

import { Clipboard } from "./clipboard.ts";
import { DateValue } from "./date.ts";
import { Dialog } from "./dialog.ts";
import { Timer, TimerHandle } from "./timer.ts";
import { VFS } from "./vfs.ts";

// Font (font.ts) is typing only: its class is hand-written font.wren.
export const STDLIB_SERVICES = [VFS, Clipboard, Dialog, Timer, TimerHandle, DateValue] as const;
