// The `file:` URLs Filer claims: `file:///Home/Documents/a%20b.txt` names
// the VFS path `/Home/Documents/a b.txt`. Only the local form — a host
// (`file://server/…`) is another machine's, which Yore cannot reach.

/** The VFS path a `file:` URL names, or null when it names none here. */
export function filePathOfUrl(url: URL): string | null {
  if (url.protocol !== "file:" || (url.host && url.host !== "localhost")) return null;
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (!path.startsWith("/") || path.split("/").some((part) => part === "..")) return null;
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}
