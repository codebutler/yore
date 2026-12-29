// A music player, offered to the system it runs on: the keyboard's play keys
// and other programs can steer it, and see what it plays. Where the system
// has no such thing the player just plays.
import {
  nowPlayingHost,
  type NowPlaying,
  type OfferedPlayer,
  type PlayerControls,
} from "../../platform/now-playing.ts";

export type { NowPlaying, OfferedPlayer, PlayerControls } from "../../platform/now-playing.ts";

/**
 * Offers the app's player to the system, from its first `update` on.
 *
 * @example
 * ```ts
 * import { offerPlayer, type PlayerControls } from "../../sdk/system/audio/now-playing.ts";
 * declare const controls: PlayerControls;
 * const player = offerPlayer(controls);
 * player.update({ title: "Canon in D", state: "playing", duration: 312 });
 * ```
 */
export function offerPlayer(controls: PlayerControls): OfferedPlayer {
  let offered: OfferedPlayer | null = null;
  let over = false;
  return {
    update(now: NowPlaying) {
      if (over) return;
      offered ??= nowPlayingHost()?.offer(controls) ?? null;
      offered?.update(now);
    },
    dispose() {
      over = true;
      offered?.dispose();
      offered = null;
    },
  };
}
