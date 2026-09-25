// Icons as the VFS hands them out: always a FileIcon ({ base, inside? }).
// Records written before icons had one shape, the static listings (/Apps,
// /System) and mount xattrs still carry a bare "px-*" string; the
// dispatcher normalizes every entry on its way out.
//
// Under internal/: not public API, and never read by the Wren binding
// generator (.claude/rules/wren.md § One public API).

import type { FileIcon } from "./entries.ts";

/** An icon value from any record or xattr, as a FileIcon (null/absent kept). */
export function toVfsIcon(icon: unknown): FileIcon | null | undefined {
  if (icon == null) return icon as null | undefined;
  if (typeof icon === "string") return icon ? { base: icon } : null;
  if (typeof icon === "object" && typeof (icon as { base?: unknown }).base === "string") {
    const { base, inside } = icon as { base: string; inside?: unknown };
    return typeof inside === "string" && inside ? { base, inside } : { base };
  }
  return null;
}

/** entry with its icon normalized (the same object when there is none). */
export function withVfsIcon<T extends object>(entry: T): T {
  const icon = (entry as { icon?: unknown } | null)?.icon;
  if (icon == null) return entry;
  return { ...entry, icon: toVfsIcon(icon) };
}
