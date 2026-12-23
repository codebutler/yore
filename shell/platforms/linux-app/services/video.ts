// Films, in a VideoPlayer, by the system's FFmpeg. Their sound is the audio
// media's (macos-app/services/audio-media.ts). Given to an app whose code
// reaches the player.
import { bindVideoMedia } from "../../../../sdk/platform/video-media.ts";
import { nativeAudioAssets } from "../../../../sdk/platform/native/audio/assets.ts";
import { openLinuxFilm } from "../../../../sdk/platform/native/linux/film.ts";
import { linuxVideoMedia } from "../../../../sdk/platform/native/linux/video-media.ts";
import { packagedResourceRoot } from "../../macos-app/packaged-resources.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";

const bindVideo: SingleAppBinding = () => {
  const read = nativeAudioAssets(packagedResourceRoot());
  const media = linuxVideoMedia(
    (path) => read(path),
    (source) => openLinuxFilm(source, { hardware: true }),
  );
  return bindSeam("bindVideoMedia", () => bindVideoMedia(media));
};
export default bindVideo;
