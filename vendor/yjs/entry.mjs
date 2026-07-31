// Re-export surface for js/yorelink/y-session.js. Bundled into yjs.mjs
// by vendor/build.sh.
//
// syncProtocol writes into a lib0/encoding encoder with a leading
// message-type byte (step1 = state vector, step2 = diff, update =
// post-handshake update). encoding/decoding are the lib0 helpers that
// pack those messages into self-describing Uint8Arrays — the canonical
// Yjs sync envelope used by y-websocket and y-webrtc connectors.

import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';

export { Y, syncProtocol, awarenessProtocol, encoding, decoding };

// Explicit re-exports of every yjs symbol y-codemirror.next reads off its
// `import * as Y from 'yjs'` namespace. vendor/y-codemirror redirects that
// external import HERE, and bun resolves `Y.UndoManager` etc. against this
// bundle's top-level named exports — so they have to BE top-level, not just
// nested under `Y`. (We can't use `export * from 'yjs'`: bun's bundler drops
// it once `Y` namespace-imports the same source. Keep this list in sync with
// the namespace usages in vendor/y-codemirror/node_modules/y-codemirror.next/src/.)
export {
  UndoManager,
  createRelativePositionFromTypeIndex,
  createAbsolutePositionFromRelativePosition,
  createRelativePositionFromJSON,
  compareRelativePositions,
  relativePositionToJSON,
} from 'yjs';
