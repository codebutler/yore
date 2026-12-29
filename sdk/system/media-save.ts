/**
 * Saves the sound or film a player has loaded, where the user chooses.
 *
 * It answers the Download button of a player's controls
 * (`MediaControls.onDownload`).
 *
 * @example
 * ```wren
 * import "gui/content" for AudioPlayer, MediaControls
 * import "system/media-save" for MediaSave
 * var player = AudioPlayer.new()
 * var controls = MediaControls.new(player)
 * controls.onDownload {|e| MediaSave.saveMediaSource(player, "song.mp3") }
 * ```
 *
 * @wren-service
 */

import { saveFileDialog } from "./dialog.ts";
import { writeBlob } from "./files.ts";
import { webFetch } from "../platform/web-fetch.ts";
import type { MediaPlayer } from "../gui/toolkit.ts";
import { isWebAddress } from "../platform/web-address.ts";
import type { Program } from "./program/internal/program.ts";
import { checkMayUseNetwork } from "./scripting/internal/program-network.ts";

/** Whose the call is. */
export interface SaveMediaOptions {
  /** The program saving it (the caller supplies it). */
  readonly program?: Program;
}

/**
 * Asks where to save what `player` has loaded, and saves it there.
 *
 * Nothing happens when the player has nothing loaded, or the user cancels.
 */
export async function saveMediaSource(
  player: MediaPlayer,
  suggestedName: string,
  options: SaveMediaOptions = {},
): Promise<void> {
  const source = player.getSource();
  if (!source) return;
  if (isWebAddress(source)) await checkMayUseNetwork(options.program);
  const path = await saveFileDialog({ name: suggestedName, title: "Save Media" });
  if (!path) return;
  const response = await webFetch(source);
  if (!response.ok) throw new Error(`Could not read media (${String(response.status)})`);
  await writeBlob(path, new Uint8Array(await response.arrayBuffer()));
}
