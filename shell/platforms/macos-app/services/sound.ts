// The sound output: the bundle's SDL streams, which the Mac's audio device
// reads on its own thread, as the audio host every player plays through,
// at the volume and mute the shared settings hold. Given to an app whose code
// reaches the audio mechanism, a media player, an audio task or speech; the
// bindings for those play through the same output (audio-media.ts,
// audio-tasks.ts, speech.ts). Without an output (a toolchain with none) the
// host stays unbound, and playing says the audio graph is not available.

import { bindSeam } from "../../seams.ts";
import { bindAudioHost } from "../../../../sdk/platform/audio-host.ts";
import { restoreAudioPreferences } from "../../../../sdk/system/audio/internal/volume.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindSound: SingleAppBinding = ({ audio }) => {
  if (!audio) return () => {};
  const release = bindSeam("bindAudioHost", () => bindAudioHost(audio()));
  // The stored volume and mute, now that the host can take them: this
  // module may have loaded before the app's storage was bound.
  restoreAudioPreferences();
  return release;
};
export default bindSound;
