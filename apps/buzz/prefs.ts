// Buzz's preferences, kept with Prefs under the "buzz" app name (the system
// presence broadcaster and the chat sounds read the same keys). Every flag
// defaults to on: only an explicit false turns one off.

import { getAppValue, setAppValue } from "../../sdk/system/prefs.ts";

const APP = "buzz";

export type BuzzFlag =
  | "autoConnect"
  | "soundsEnabled"
  | "sendReadReceipts"
  | "shareActivity"
  | "shareMeetings";

export const DEFAULT_AWAY_MESSAGE = "I am away from my computer right now.";

export function buzzFlag(key: BuzzFlag): boolean {
  return getAppValue(APP, key) !== false;
}

export function setBuzzFlag(key: BuzzFlag, on: boolean): void {
  setAppValue(APP, key, on);
}

export function awayMessage(): string {
  const v = getAppValue(APP, "awayMessage");
  return typeof v === "string" ? v : DEFAULT_AWAY_MESSAGE;
}

export function setAwayMessage(text: string): void {
  setAppValue(APP, "awayMessage", text);
}
