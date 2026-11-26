// The audio media session: the app's players stop, and their teardown is
// awaited, when it quits. Given to an app whose code reaches
// sdk/platform/media.ts.

import { beginAudioMediaSession } from "../../../../sdk/platform/media.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindAudioMedia: SingleAppBinding = () => beginAudioMediaSession();
export default bindAudioMedia;
