// Re-export surface for js/collab/y-session.js. Bundled into yjs.mjs by
// vendor/build.sh. syncProtocol is re-exported even though y-session
// uses Y.encodeStateVector/Y.encodeStateAsUpdate directly — keeping the
// canonical handshake helpers on the surface so future apps can opt in
// without re-vendoring.

import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';

export { Y, syncProtocol, awarenessProtocol };
