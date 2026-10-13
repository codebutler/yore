// UI sounds arm after the desktop is revealed, so boot-time mounts stay quiet.
import { installUiSounds } from "./sounds.ts";

/** Sounds arm only after the desktop is revealed, so boot-time mounts
 *  (startup items, restored windows) never tick. Open cues wait one step
 *  longer, until `bootRevealed` settles: the host's deferred boot reveal
 *  (the browser's font-ready batch runs up to 500 ms after fonts load,
 *  which can be after the curtain lifts, and those arrivals are boot mounts,
 *  not a gesture). */
export function armUiSounds(bootRevealed: Promise<void>): () => void {
  let openCues = false;
  const release = () => {
    openCues = true;
  };
  void bootRevealed.then(release, release);
  return installUiSounds(() => openCues);
}
