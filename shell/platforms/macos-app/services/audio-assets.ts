// The audio asset reader: the bundle's resources by their repo-relative
// names (a SoundFont), what the app reads by `blob:`/`data:` URL (a MIDI file
// it opened) and the web. Given to an app whose code reaches
// sdk/platform/audio-assets.ts.

import { bindSeam } from "../../seams.ts";
import { bindAudioAssets } from "../../../../sdk/platform/audio-assets.ts";
import { nativeAudioAssets } from "../../../../sdk/platform/native/audio/assets.ts";
import { packagedResourceRoot } from "../packaged-resources.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindAssets: SingleAppBinding = () =>
  bindSeam("bindAudioAssets", () => bindAudioAssets(nativeAudioAssets(packagedResourceRoot())));
export default bindAssets;
