// Whether web pages can play sound and video on this computer. WebKit plays with
// GStreamer, and ends the page's process where that has no way to the speakers,
// even for a silent film: such a page must not have a player at all.
import { execFile } from "node:child_process";

/** Asks GStreamer, whose program says no by ending with 1. When it cannot be
 *  asked pages keep their players: the package brings what they need. */
export function playsMedia(inspect = "gst-inspect-1.0"): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(inspect, ["--exists", "autoaudiosink"], { timeout: 10_000 }, (error) => {
      resolve(error?.code !== 1);
    });
  });
}
