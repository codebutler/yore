// The speech session: the app's voices close, and their teardown is
// awaited, when it quits. (The macOS app binds no speech audio, so speaking
// says it is not available.) Given to an app whose code reaches speech.

import { beginSpeechSession } from "../../../../sdk/system/speech/internal/lifetime.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindSpeech: SingleAppBinding = () => beginSpeechSession();
export default bindSpeech;
