// Films, in a VideoPlayer, by the system's FFmpeg in a process of its own: what
// Quick Look, a post or an archive shows is a stranger's. Their sound is the
// audio media's (macos-app/services/audio-media.ts). Given to an app whose code
// reaches the player.
import { bindVideoMedia } from "../../../../sdk/platform/video-media.ts";
import { nativeAudioAssets } from "../../../../sdk/platform/native/audio/assets.ts";
import { openApartFilm } from "../../../../sdk/platform/native/linux/apart.ts";
import { linuxVideoMedia } from "../../../../sdk/platform/native/linux/video-media.ts";
import { packagedResourceRoot } from "../../macos-app/packaged-resources.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";

const bindVideo: SingleAppBinding = () => {
  const read = nativeAudioAssets(packagedResourceRoot());
  const media = linuxVideoMedia((path) => read(path), openApartFilm);
  return bindSeam("bindVideoMedia", () => bindVideoMedia(media));
};
export default bindVideo;
