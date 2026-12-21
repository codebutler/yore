// The speech session: the app's voices close, and their teardown is
// awaited, when it quits. A voice speaks through the sound output
// (sound.ts); without an output, speaking says speech is not available.
// Given to an app whose code reaches speech.

import { bindSeam } from "../../seams.ts";
import { unavailable } from "../../unavailable.ts";
import { bindSpeechAudio } from "../../../../sdk/platform/speech.ts";
import { createNativeSpeechAudio } from "../../../../sdk/platform/native/audio/speech.ts";
import { beginSpeechSession } from "../../../../sdk/system/speech/internal/lifetime.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindSpeech: SingleAppBinding = ({ audio, platformName }) => {
  const unbind = bindSeam("bindSpeechAudio", () =>
    bindSpeechAudio(() =>
      audio ? createNativeSpeechAudio(audio()) : unavailable("Speech audio", platformName),
    ),
  );
  const end = beginSpeechSession();
  return async () => {
    try {
      await end();
    } finally {
      unbind();
    }
  };
};
export default bindSpeech;
