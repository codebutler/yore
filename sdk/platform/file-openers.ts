// Which programs open a file, where the system itself keeps count (Linux's
// MIME database and the defaults the user set in it), and what runs a script
// where that is a program of its own. Unbound, the apps' own manifests say,
// and a script runs in the desktop.

export interface FileOpenersHost {
  /** The ids of the apps that open a file of this name (and content type,
   *  when one was found), the user's default first. */
  openers(file: { readonly name: string; readonly mime?: string }): readonly string[];
  /** The kind of file this is, to choose its app for good; null when the
   *  system cannot tell. */
  kindOf?(file: { readonly name: string; readonly mime?: string }): FileKind | null;
  /** Runs the Wren script at `path` and gives it `files` to open. */
  runScript?(path: string, files: readonly string[]): Promise<void>;
}

export interface FileKind {
  /** What the system calls it ("PDF document"). */
  readonly label: string;
  /** Has app `id` open every file of the kind from now on. */
  openWith(id: string): void;
}

let current: FileOpenersHost | null = null;

export function bindFileOpenersHost(host: FileOpenersHost): () => void {
  if (current) throw new Error("The file openers are already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function fileOpenersHost(): FileOpenersHost | null {
  return current;
}
