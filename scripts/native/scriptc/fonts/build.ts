import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { coreFontFilePaths } from "../../../../sdk/platform/font-assets.ts";
import { packAssets } from "./pack.ts";

const destination = process.argv[2];
if (!destination) throw new Error("Expected an output directory");
const root = fileURLToPath(new URL("../../../../", import.meta.url));
packAssets(root, resolve(destination), [...coreFontFilePaths(), ...process.argv.slice(3)]);
