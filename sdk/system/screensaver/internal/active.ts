// Whether a screen saver has the screen: a bus property the full-screen
// runner (shell/screensaver-runner.ts) sets and everyone else reads — Buzz's
// away status, the awareness snapshot, Wren's Screensaver.active.
// Subscribers fire with (next, prev); the initial call carries (false,
// undefined). meta-tracker mirrors this topic by STRING, so the topic name is
// load-bearing — don't rename it.

import { property as busProperty } from "../../bus.ts";

export const TOPIC_SCREENSAVER_ACTIVE = "yore.screensaver.active";

/** Whether a screen saver has the screen now. */
export const screensaverActive = busProperty(TOPIC_SCREENSAVER_ACTIVE, false);
