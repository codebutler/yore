// What keeps the words of the user's files
// (`/usr/lib/yore/session/search/main.mjs`, build-desktop.ts), run by the
// shared Bun as `yore-search`.
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { xdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";

const lib = dirname(process.execPath);
// Where PDFium is (compiledResourcePaths), before anything asks.
Reflect.set(
  globalThis,
  Symbol.for("yore.packaged.resources"),
  pathToFileURL(`${join(lib, "assets")}/`).href,
);
const { main } = await import("../../../shell/platforms/linux-search/daemon.ts");
await main(xdgFolders(process.env, homedir()), join(lib, "../../bin/yore-search"));
