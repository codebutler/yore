import { fileURLToPath } from "node:url";
import { buildEmbeddedApp } from "../fonts/link.ts";
import { calcAssetPaths } from "./asset-paths.ts";
const [renderer, destination] = process.argv.slice(2);
if (!renderer || !destination) throw new Error("Expected renderer FFI profile and build directory");
buildEmbeddedApp(
  renderer,
  destination,
  fileURLToPath(new URL("./main.ts", import.meta.url)),
  "calc",
  calcAssetPaths(fileURLToPath(new URL("../../../../", import.meta.url))),
);
