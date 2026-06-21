// Re-export surface for js/network/index.js. Trystero is a WebRTC
// peer-to-peer matchmaking library; we ship the nostr-relay signaling
// strategy only (the torrent-tracker strategy is unused). The consumer
// does `import * as trystero from '../../vendor/trystero/trystero.mjs'`
// so this entry must surface the full nostr export shape.
// Bundled (with @trystero-p2p/core + @noble/secp256k1 inlined) into
// vendor/trystero/trystero.mjs by vendor/build.sh.

export * from "@trystero-p2p/nostr";
