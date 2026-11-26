// The file-type sniffer's session: its worker ends when the app quits.
// Given to an app whose code sniffs files.

import { beginMagicSnifferSession } from "../../../../sdk/system/files/internal/magic.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindMagic: SingleAppBinding = () => beginMagicSnifferSession();
export default bindMagic;
