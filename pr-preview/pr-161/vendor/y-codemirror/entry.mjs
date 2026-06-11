// Re-export surface for js/apps/text/share.js — the OFFICIAL CodeMirror⇆Yjs
// binding (y-codemirror.next). It owns the Y.Text⇆editor sync AND the remote
// cursor/selection rendering, replacing Text's hand-rolled textarea binding +
// mirror-overlay caret math.
//
// Bundled into y-codemirror.mjs by vendor/build.sh via this subdir's build.mjs
// (a programmatic Bun.build), NOT the default CLI bundle. The catch: y-codemirror
// peer-depends on `yjs`, `@codemirror/state`, AND `@codemirror/view` — all THREE
// are singletons (a second copy of yjs breaks shared types; a second copy of CM
// core means the sync ViewPlugins silently never attach to the editor). There's
// no import map in this app, so each vendor *.mjs is its own module graph and
// nothing dedupes across files. build.mjs therefore keeps those three EXTERNAL,
// rewriting them to the sibling bundles (../yjs/yjs.mjs, ../codemirror/codemirror.mjs)
// so this binding rides the exact same copies the rest of the app uses. lib0/*
// utilities are stateless, so they're inlined here (a duplicate is harmless).
export { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
