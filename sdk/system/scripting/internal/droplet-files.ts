// Which file is which droplet, as the droplet runner registered them
// (sdk/wren/droplets.ts). A record's `creator` says `droplet:<name>` once
// Save as Droplet or Make App stamped it, but that stamp is part of the
// record: a copy keeps it, and a neighbor may send one. So the stamp counts
// only on the file that is registered, in the Droplets folder, where only
// the user puts files. Every other script is an ordinary file.

export interface DropletFile {
  /** The file's record id. */
  readonly inode: unknown;
  /** An ad-hoc run of a script from outside the Droplets folder. */
  readonly hidden: boolean;
  /** Its folder. */
  readonly folder: string;
  /** Save as Droplet or Make App stamped it. */
  readonly saved: boolean;
}

/** Every registered droplet, by its app id. */
export const dropletFiles = new Map<string, DropletFile>();

/** The droplet a file is, or null for one that is none: not stamped, not in
 *  the Droplets folder, or a copy. */
export function dropletOfFile(file: { id?: unknown; path?: string | null }): string | null {
  if (file.id === undefined || file.id === null) return null;
  for (const [id, droplet] of dropletFiles) {
    if (droplet.inode !== file.id || droplet.hidden || !droplet.saved) continue;
    const { path } = file;
    // One just moved out (to the Trash, say) is registered a moment longer.
    if (path && path.slice(0, path.lastIndexOf("/")) !== droplet.folder) return null;
    return id;
  }
  return null;
}

/** Whether app `id` is a droplet whose file was stamped. */
export function isSavedDroplet(id: string): boolean {
  const droplet = dropletFiles.get(id);
  return droplet !== undefined && !droplet.hidden && droplet.saved;
}
