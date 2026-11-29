// The file export session: a file dragged out of the app finishes
// exporting before the app's files go. Given to an app whose code drags
// files out.

import { beginFileExports } from "../../../../sdk/system/files/internal/file-transfer.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindFileExports: SingleAppBinding = () => beginFileExports();
export default bindFileExports;
