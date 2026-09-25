// js/apps/chirp/service/suggested-follows.ts — cold-start suggested npubs.
// Ships empty; Eric fills in his stable npub later.

export interface SuggestedFollow {
  /** npub or 64-hex pubkey */
  npub: string;
  label?: string;
}

/** In-repo suggested follows. Intentionally empty at ship. */
export const SUGGESTED_FOLLOWS: readonly SuggestedFollow[] = [];
