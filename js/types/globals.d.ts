// Type-only declarations for non-TS-aware bits of the project. Pure
// metadata for `tsc --noEmit`/editor IntelliSense — never loaded at
// runtime. Picked up automatically because js/types/ falls under the
// `include` glob in jsconfig.json.

// CSS modules imported with the `with { type: 'css' }` attribute.
// Resolve as a CSSStyleSheet ready to push onto adoptedStyleSheets.
declare module '*.css' {
  const sheet: CSSStyleSheet;
  export default sheet;
}

// Globals exposed via <script> tags in index.html (per CLAUDE.md:
// third-party JS goes in as a script global, not esm.run).
declare const Matter: any;

// Legacy/vendor browser quirks + debug hooks we attach to window.
interface Window {
  webkitAudioContext?: typeof AudioContext;
  SelfieSegmentation?: any;   // MediaPipe Selfie Segmentation (Cam)
  Module?: any;               // Emscripten module shim (DOOM)
  __bsod?: any;               // BSOD debug hook
  __talkDiag?: any;           // Buddies debug hook
  cbBus?: any;                // js/bus.js DevTools surface
}
