// Re-export surface for js/collab/y-session.js. Bundled into yjs.mjs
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
