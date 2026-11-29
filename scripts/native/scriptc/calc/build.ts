import { readdirSync } from "node:fs";
import { join } from "node:path";
import { coreFontFilePaths } from "../../../../sdk/platform/font-assets.ts";
import { buildStandalone, repository } from "../standalone/build.ts";

const directory = "img/icons/pixelarticons";
const icons = readdirSync(join(repository, directory))
  .filter((file) => file.endsWith(".svg"))
  .sort()
  .map((file) => directory + "/" + file);
buildStandalone({
  name: "calc",
  entry: new URL("./main.ts", import.meta.url),
  assets: [...coreFontFilePaths(), ...icons],
});
