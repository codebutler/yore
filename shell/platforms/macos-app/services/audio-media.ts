// The audio media session: the app's players stop, and their teardown is
// awaited, when it quits. Its players decode in a worker of their own
// (AudioToolbox) and play through the sound output (sound.ts); without an
// output, playing says sound is not available. Given to an app whose code
// reaches sdk/platform/media.ts.

import { bindSeam } from "../../seams.ts";
import { unavailable } from "../../unavailable.ts";
import { beginAudioMediaSession, bindAudioMedia } from "../../../../sdk/platform/media.ts";
import { nativeAudioAssets } from "../../../../sdk/platform/native/audio/assets.ts";
import { nativeAudioMedia } from "../../../../sdk/platform/native/audio/media.ts";
import { packagedResourceRoot } from "../packaged-resources.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindMedia: SingleAppBinding = ({ audio, platformName }) => {
  const read = nativeAudioAssets(packagedResourceRoot());
  const unbind = bindSeam("bindAudioMedia", () =>
    bindAudioMedia(
      audio
        ? nativeAudioMedia(audio(), { read: (path, signal) => read(path, signal) })
        : () => unavailable("Sound", platformName),
    ),
  );
  const end = beginAudioMediaSession();
  return async () => {
    try {
      await end();
    } finally {
      unbind();
    }
  };
};
export default bindMedia;
