// VFS — the desktop filesystem, as the Wren stdlib's `VFS` class. The
// descriptor is the whole binding: the Wren class, the host dispatch, Help's
// member list and Scribe's completions derive from it. Prose and executed
// examples live in docs/wren/desktop/vfs.md; the implementation is
// vfs.host.ts. Pure: imported by the snapshot gate and tests under bun.

import { defineService, method } from "../bindings/define.ts";
import { t } from "../bindings/types.ts";

// Entry fields are optional because the VFS types them so: a system mount's
// entries need not carry an id. The host passes them through unchanged.
const id = t.optional(t.string);

/** What `write`/`writeBin` return. */
const written = t.record({ path: t.path, id });

export const VFS = defineService("VFS", {
  description:
    "Reads and writes files on the desktop's filesystem. Writes are limited to /Home and a neighbor's shared folder.",
  methods: {
    read: method({ path: t.path }, t.string, "The text of the file at path."),
    write: method(
      { path: t.path, body: t.string },
      written,
      "Writes body to path as a text file; returns the file's path and id.",
    ),
    readBlob: method({ path: t.path }, t.bytes, "The raw bytes of the file at path, as a String."),
    writeBin: method(
      { path: t.path, bytes: t.bytes },
      written,
      "Writes raw bytes to path; returns the file's path and id.",
    ),
    list: method(
      { path: t.path },
      t.list(
        t.record({
          path: t.optional(t.path),
          name: t.optional(t.string),
          type: t.optional(t.string),
          id,
        }),
      ),
      "The items in the folder at path.",
    ),
    stat: method(
      { path: t.path },
      t.optional(t.record({ path: t.optional(t.path), type: t.optional(t.string), id })),
      "The path, type and id of the item at path, or null if nothing is there.",
    ),
    exists: method({ path: t.path }, t.bool, "Whether a file or folder is at path."),
    mkdir: method({ path: t.path }, t.void, "Creates a folder at path."),
    moveToTrash: method({ path: t.path }, t.void, "Moves the item at path to the Trash."),
  },
});
