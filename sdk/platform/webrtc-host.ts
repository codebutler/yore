/** WebRTC implementation supplied to the peer transport. This browser/native
 * realization is separate from the value-only network-status/probe contract. */
export type PeerConnectionProvider = () => typeof RTCPeerConnection | null;
let current: PeerConnectionProvider | null = null;

export function peerConnectionClass(): typeof RTCPeerConnection | null {
  if (!current) throw new Error("WebRTC transport host is not bound");
  return current();
}

export function bindPeerConnectionProvider(provider: PeerConnectionProvider): () => void {
  if (current) throw new Error("WebRTC transport host is already bound");
  current = provider;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === provider) current = null;
  };
}
