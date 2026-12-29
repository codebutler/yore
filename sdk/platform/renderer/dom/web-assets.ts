// Reader-supplied, bundled document fonts. These are public application assets,
// never files from the viewer's VFS. The gateway keeps them on the site's origin.
import { WEB_ASSET_ROOT } from "../web-document-policy.ts";

/** The style sheet that names those fonts, as a file of the repository: what a
 *  packaged app that shows such pages carries, with the fonts in it. */
export const WEB_FONT_SHEET = "sdk/platform/renderer/dom/styles/fonts.css";

export async function serveWebAsset(
  path: string,
  method: string,
): Promise<{ status: number; headers?: Record<string, string>; body: string | Uint8Array }> {
  if (method !== "GET" && method !== "HEAD") return { status: 405, body: "Method Not Allowed" };
  let url: URL;
  let mime: string;
  const font = /^\/\.yore\/fonts\/([a-zA-Z0-9_-]+\.(woff2|ttf))$/.exec(path);
  if (path === `${WEB_ASSET_ROOT}fonts.css`) {
    url = new URL("./styles/fonts.css", import.meta.url);
    mime = "text/css; charset=utf-8";
  } else if (font) {
    url = new URL(`../../../../fonts/${String(font[1])}`, import.meta.url);
    mime = font[2] === "woff2" ? "font/woff2" : "font/ttf";
  } else return { status: 404, body: "Not Found" };
  const response = await fetch(url);
  if (!response.ok) return { status: 404, body: "Not Found" };
  const body = path.endsWith(".css")
    ? (await response.text()).replaceAll("../../../../../fonts/", `${WEB_ASSET_ROOT}fonts/`)
    : new Uint8Array(await response.arrayBuffer());
  return { status: 200, headers: { "content-type": mime }, body: method === "HEAD" ? "" : body };
}
