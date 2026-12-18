// The OS clipboard for Copy, Cut and Paste commands (the menu bar's Edit ▸
// Copy among them): without it they are not offered. A key press in a text
// field reaches the clipboard through its window either way. Given to an app
// whose code reaches sdk/platform/clipboard.ts.

import { bindSeam } from "../../seams.ts";
import { unavailable } from "../../unavailable.ts";
import { bindClipboardHost } from "../../../../sdk/platform/clipboard.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindClipboard: SingleAppBinding = ({ clipboard, platformName }) => {
  if (!clipboard) unavailable("The clipboard", platformName);
  return bindSeam("bindClipboardHost", () => bindClipboardHost(clipboard));
};
export default bindClipboard;
