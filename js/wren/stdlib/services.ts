// Every stdlib service generated from a binding descriptor, in load order.
// Pure (descriptors only): the snapshot gate, Help's member lists, Scribe's
// completions and the round-trip test read this list; stdlib.ts pairs each
// entry with its `.host.ts` implementation.

import { Clipboard } from "./clipboard.ts";
import { VFS } from "./vfs.ts";

export const STDLIB_SERVICES = [VFS, Clipboard] as const;
