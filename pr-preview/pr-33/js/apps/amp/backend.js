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

const _loadedScripts = new Map(); // url -> Promise

export function loadScript(url) {
  if (_loadedScripts.has(url)) return _loadedScripts.get(url);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Failed to load: ' + url));
    document.head.appendChild(s);
  });
  _loadedScripts.set(url, p);
  return p;
}

// audioWorklet.addModule throws if called twice for the same URL on the same
// context. Cache per (ctx, url) so backends can call it freely during init.
const _loadedWorkletModules = new WeakMap();
export function loadWorkletModule(audioCtx, url) {
  let perCtx = _loadedWorkletModules.get(audioCtx);
  if (!perCtx) {
    perCtx = new Map();
    _loadedWorkletModules.set(audioCtx, perCtx);
  }
  if (perCtx.has(url)) return perCtx.get(url);
  const p = audioCtx.audioWorklet.addModule(url);
  perCtx.set(url, p);
  return p;
}

export async function createBackend(name) {
  if (name === 'fluidsynth') {
    const { FluidSynthBackend } = await import('./backend-fluidsynth.js');
    return new FluidSynthBackend();
  }
  if (name === 'soundfont') {
    const { SoundfontBackend } = await import('./backend-soundfont.js');
    return new SoundfontBackend();
  }
  if (name === 'hybrid') {
    const { HybridBackend } = await import('./backend-hybrid.js');
    return new HybridBackend();
  }
  throw new Error('Unknown backend: ' + name);
}
