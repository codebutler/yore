import { boundFileSystem } from "./files-binding.ts";

/** What a file view knows of a file it wants a small picture of. */
export interface ThumbnailAsk {
  readonly type: string;
  readonly modifiedAt?: number;
  readonly size?: number;
  /** The square it is to fit, in device pixels. */
  readonly px: number;
  /** Ends when nobody waits for it any more. */
  readonly signal: AbortSignal;
}

const PICTURED = new Set(["image", "movie", "page", "note", "txt", "wren", "file"]);

/** Whether a file of this type may have a thumbnail ("file": its content
 *  says). An alias, a folder or an app never has. */
export function mayHaveThumbnail(type: string | undefined): boolean {
  return type !== undefined && PICTURED.has(type);
}

/** The picture the file system at `path` makes of a file itself, or null for
 *  none; undefined where it makes none, and the file is read to draw one. */
export async function fileThumbnail(
  path: string,
  ask: ThumbnailAsk,
): Promise<Blob | null | undefined> {
  return boundFileSystem().thumbnail?.(path, ask);
}
