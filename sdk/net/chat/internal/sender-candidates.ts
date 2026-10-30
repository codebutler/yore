type Candidate = {
  pubkey: string;
  screenName: string | null;
  peerId?: string;
  ecdhPubkey?: string;
};
type IsLocalProxyPeer = (peerId: string) => boolean;
type VerifySignature = (
  inner: object,
  sig: string,
  pubkey: string,
  kind: string,
) => Promise<boolean>;

/** Bind signed lobby actions to the peer that announced their identity. */
export function senderCandidatesForPeer<T extends Candidate>(
  peerId: string,
  ownPeerId: string,
  roster: readonly T[],
  me: Candidate | null,
  isLocalProxyPeer: IsLocalProxyPeer,
): Candidate[] {
  if (peerId === ownPeerId)
    return [...(me ? [me] : []), ...roster.filter((r) => isLocalProxyPeer(r.peerId || ""))];
  return roster.filter((r) => r.peerId === peerId);
}

export async function resolveSignedSender(
  peerId: string,
  ownPeerId: string,
  roster: readonly Candidate[],
  me: Candidate | null,
  inner: object,
  sig: string,
  kind: string,
  isLocalProxyPeer: IsLocalProxyPeer,
  verifySignature: VerifySignature,
): Promise<{ pubkey: string; screenName: string } | null> {
  for (const candidate of senderCandidatesForPeer(
    peerId,
    ownPeerId,
    roster,
    me,
    isLocalProxyPeer,
  )) {
    if (await verifySignature(inner, sig, candidate.pubkey, kind))
      return { pubkey: candidate.pubkey, screenName: candidate.screenName || "?" };
  }
  return null;
}
