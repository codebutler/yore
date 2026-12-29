// Picking one of the computer's files for a program that wants its bytes (a
// picture for a post): the host's own Open panel. Given to an app whose code
// reaches the file host.

import { bindSeam } from "../../seams.ts";
import { bindFileHost } from "../../../../sdk/platform/files.ts";
import { panelFileHost } from "../../../../sdk/system/files/internal/panel-file-host.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindFiles: SingleAppBinding = () =>
  bindSeam("bindFileHost", () => bindFileHost(panelFileHost));
export default bindFiles;
