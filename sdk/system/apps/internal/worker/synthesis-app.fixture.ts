import { createSpeechAudio } from "../../../../platform/speech.ts";
import { createSynthesis } from "../../../speech/internal/synthesis.ts";
import { synthesisWorkers } from "../../../speech/internal/synthesis-worker-factory.ts";

export function create() {
  const first = createSynthesis(),
    second = createSynthesis();
  return {
    show() {},
    hide() {},
    isVisible: () => false,
    // Deliberately leave both warm engines to the enclosing app host owner.
    onQuit() {},
    synthesisBound: () => synthesisWorkers.bound(),
    audioRefusal() {
      try {
        createSpeechAudio();
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      throw new Error("Unexpected app-worker speech audio binding");
    },
    async render() {
      const [a, b] = await Promise.all([
        first.render("sam", "Hello."),
        second.render("sam-elf", "Hello."),
      ]);
      if (!a || !b) throw new Error("Expected speech samples");
      return {
        rates: [a.sampleRate, b.sampleRate],
        nonSilent: [a, b].every((samples) => samples.pcm.some((x) => Math.abs(x) > 0.001)),
        energies: [a.energy[256], b.energy[256]],
        distinct: a.pcm.length !== b.pcm.length || a.pcm.some((x, i) => x !== b.pcm[i]),
      };
    },
    async retired() {
      await Promise.all([first.dispose(), second.dispose()]);
      return true;
    },
  };
}
