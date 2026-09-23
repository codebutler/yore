// FileList / DirList — pure, bun-tested: path arithmetic, VB6's Pattern
// matching, and the rows each list shows. No VFS here (the controls read it
// lazily), so the registry stays importable headless.

/** A VFS listing entry, as far as these lists care. */
export interface FileEntry {
  readonly name: string;
  readonly type?: string;
}

export function normalizePath(path: string): string {
  const parts = path.split("/").filter((p) => p && p !== ".");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "..") out.pop();
    else out.push(part);
  }
  return "/" + out.join("/");
}

export function joinPath(dir: string, name: string): string {
  return normalizePath(`${dir}/${name}`);
}

export function parentPath(path: string): string {
  const p = normalizePath(path);
  return p === "/" ? "/" : p.slice(0, p.lastIndexOf("/")) || "/";
}

/** VB6's Pattern: `;`-separated wildcards (`*` any run, `?` one character),
 *  case-insensitive; empty or `*.*` shows everything. */
export function matchesPattern(name: string, pattern: string): boolean {
  const parts = pattern
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length || parts.includes("*.*") || parts.includes("*")) return true;
  return parts.some((part) => {
    const re = new RegExp(
      "^" +
        part
          .split("")
          .map((ch) =>
            ch === "*" ? ".*" : ch === "?" ? "." : ch.replace(/[\\^$.|+()[\]{}]/g, "\\$&"),
          )
          .join("") +
        "$",
      "i",
    );
    return re.test(name);
  });
}

const isFolder = (e: FileEntry) => e.type === "folder";
const byName = (a: FileEntry, b: FileEntry) => a.name.localeCompare(b.name);

/** A FileList's rows: the files (not folders) matching the pattern, by name. */
export function fileRows(entries: readonly FileEntry[], pattern: string): string[] {
  return entries
    .filter((e) => !isFolder(e) && matchesPattern(e.name, pattern))
    .sort(byName)
    .map((e) => e.name);
}

export interface DirRow {
  /** The folder this row opens. */
  readonly path: string;
  readonly label: string;
  /** Indent level: the ancestors, then the open folder, then its children. */
  readonly depth: number;
  /** The open folder itself (VB6 highlights it). */
  readonly current: boolean;
}

/** A DirList's rows, as VB6's DirListBox draws them: every folder from the
 *  root down to `path`, then the folders inside it. */
export function dirRows(path: string, entries: readonly FileEntry[]): DirRow[] {
  const at = normalizePath(path);
  const parts = at === "/" ? [] : at.slice(1).split("/");
  const rows: DirRow[] = [{ path: "/", label: "/", depth: 0, current: at === "/" }];
  parts.forEach((part, i) => {
    const p = "/" + parts.slice(0, i + 1).join("/");
    rows.push({ path: p, label: part, depth: i + 1, current: p === at });
  });
  for (const e of entries.filter(isFolder).sort(byName))
    rows.push({
      path: joinPath(at, e.name),
      label: e.name,
      depth: parts.length + 1,
      current: false,
    });
  return rows;
}
