// Which programs open a file, where the system itself keeps count (Linux's
// MIME database and the defaults the user set in it). Unbound, the apps'
// own manifests say.

export interface FileOpenersHost {
  /** The ids of the apps that open a file of this name (and content type,
   *  when one was found), the user's default first. */
  openers(file: { readonly name: string; readonly mime?: string }): readonly string[];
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
