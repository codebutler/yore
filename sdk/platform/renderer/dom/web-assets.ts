// Reader-supplied, bundled document fonts. These are public application assets,
// never files from the viewer's VFS. The gateway keeps them on the site's origin.
import { WEB_ASSET_ROOT } from "../../../system/web/document.ts";
import type { HttpResponse } from "../../../system/web/internal/proxy-http.ts";

export async function serveWebAsset(path: string, method: string): Promise<HttpResponse> {
  if (method !== "GET" && method !== "HEAD") return { status: 405, body: "Method Not Allowed" };
  let url: URL;
  let mime: string;
  const font = /^\/\.yore\/fonts\/([a-zA-Z0-9_-]+\.(woff2|ttf))$/.exec(path);
  if (path === `${WEB_ASSET_ROOT}fonts.css`) {
    url = new URL("./styles/fonts.css", import.meta.url);
    mime = "text/css; charset=utf-8";
  } else if (font) {
    url = new URL(`../../../../fonts/${font[1]}`, import.meta.url);
    mime = font[2] === "woff2" ? "font/woff2" : "font/ttf";
  } else return { status: 404, body: "Not Found" };
  const response = await fetch(url);
  if (!response.ok) return { status: 404, body: "Not Found" };
  const body = path.endsWith(".css")
    ? (await response.text()).replaceAll("../../../../../fonts/", `${WEB_ASSET_ROOT}fonts/`)
    : new Uint8Array(await response.arrayBuffer());
  return { status: 200, headers: { "content-type": mime }, body: method === "HEAD" ? "" : body };
}
