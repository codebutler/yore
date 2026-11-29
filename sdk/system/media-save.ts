import { saveFileDialog } from "./dialog.ts";
import { writeBlob } from "./files.ts";
import type { MediaPlayer } from "../gui/toolkit.ts";

/** Save the source currently playing, through the desktop file picker. */
export async function saveMediaSource(player: MediaPlayer, suggestedName: string): Promise<void> {
  const source = player.getSource();
  if (!source) return;
  const path = await saveFileDialog({ name: suggestedName, title: "Save Media" });
  if (!path) return;
  const response = await fetch(source);
  if (!response.ok) throw new Error(`Could not read media (${String(response.status)})`);
  await writeBlob(path, new Uint8Array(await response.arrayBuffer()));
}
