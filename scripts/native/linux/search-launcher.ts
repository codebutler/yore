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
if (process.argv.includes("read")) {
  // Shut in: it could not even ask where the user's folders are.
  const { runReader } = await import("../../../shell/platforms/linux-search/reader.ts");
  await runReader();
} else {
  const { main } = await import("../../../shell/platforms/linux-search/daemon.ts");
  await main(xdgFolders(process.env, homedir()), [
    join(lib, "yore-keep"),
    // (PDFium; naming something to read is what shuts it in.)
    "--read",
    join(lib, "assets"),
    join(lib, "../../bin/yore-search"),
    "read",
  ]);
}
