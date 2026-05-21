// DOOM (chocolate-doom wasm vendored under vendor/doom/). Single
// windowed app — no wallpaper twin; the engine takes too much canvas
// real estate to read at desktop scale. P2P deathmatch will plug into
// the existing Trystero stack via a WebSocket polyfill (see
// js/apps/doom/net.js once it lands).
export const manifest = {
  label: 'DOOM',
  kind: 'app',
  category: 'game',
  icon: 'px-gun',
  module: () => import('./index.js'),
};
