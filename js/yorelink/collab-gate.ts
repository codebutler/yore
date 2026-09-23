// YoreLink peer editability. y-session reports connecting / disconnected while
// no verified host is present and describes both as read-only (Text already
// honors that; Slide did not — issue #1038). Hosts are always editable.

/** A peer may author only while the session state is `connected`. */
export function peerSessionEditable(state: string): boolean {
  return state === "connected";
}

/**
 * Banner for a peer that is not authoring. Null once a verified host is
 * present. Copy matches Text so the two editors narrate the same session.
 */
export function peerReadOnlyBanner(state: string): string | null {
  if (state === "connected") return null;
  if (state === "connecting") return "Connecting to host…";
  return "Host disconnected — this session is read only.";
}
