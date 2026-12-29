// The General MIDI synthesizer (Groove, a program's `Audio.synth()`): FluidSynth
// in an audio graph worker, playing through the sound output. Given to an app
// whose code reaches the synthesizer seam, after the sound output and the audio
// tasks it needs.

import { bindSeam } from "../../seams.ts";
import { unavailable } from "../../unavailable.ts";
import { bindMidiSynthFactory } from "../../../../sdk/platform/midi-synth.ts";
import { nativeMidiSynthFactory } from "../../../../sdk/platform/native/audio/midi-synth.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindMidiSynth: SingleAppBinding = ({ audio, platformName }) =>
  bindSeam("bindMidiSynthFactory", () =>
    bindMidiSynthFactory(audio ? nativeMidiSynthFactory : () => unavailable("Sound", platformName)),
  );
export default bindMidiSynth;
