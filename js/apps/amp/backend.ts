// MIDI playback backend abstraction.
//
// A backend hides the differences between MIDI engines from the scheduler
// in midi-player.js. The scheduler only calls four methods:
//   - init(audioCtx, destination)  one-time setup; lazy-load CDN scripts; wire
//                                  output into the master gain
//   - prepare(midi)                per-MIDI setup (e.g. load instruments)
//   - isReady(midi)                sync flag for "Loading…" UI
//   - scheduleNote(track, note, when)
//   - silenceAll()                 stop pending + held notes immediately
//
// Backends live in their own files and are dynamically imported by name so
// the unused one isn't downloaded.

export async function createBackend(name: string) {
  if (name === "fluidsynth") {
    const { FluidSynthBackend } = await import("../../midi-fluidsynth.ts");
    return new FluidSynthBackend();
  }
  if (name === "soundfont") {
    const { SoundfontBackend } = await import("./backend-soundfont.ts");
    return new SoundfontBackend();
  }
  if (name === "hybrid") {
    const { HybridBackend } = await import("./backend-hybrid.ts");
    return new HybridBackend();
  }
  throw new Error("Unknown backend: " + name);
}
