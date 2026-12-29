// Which programs' notifications the user wants to see, where the desktop shows
// those of every program (the Linux desktop). Settings ▸ Notifications and the
// tray write it, the desktop follows it; both are system preferences, which
// every program shares. In a browser, or on a Mac, nothing reads it.
//
// TypeScript only, like the settings it is for: no Wren service.

import { systemPreference } from "../platform/system-preferences.ts";
import { onLocalStorageKeyChange } from "../platform/storage.ts";
import { isRecord } from "../std/record.ts";
import { storage } from "./prefs/app-state.ts";

export interface NoticeSettings {
  /** Do Not Disturb: none is shown but those that cannot wait. */
  readonly quiet: boolean;
  /** The programs whose notifications are not shown, by `Notice.program`,
   *  and what they are called. */
  readonly muted: Readonly<Record<string, string>>;
}

const KEY = systemPreference("yore.notices");

export function noticeSettings(): NoticeSettings {
  let kept: unknown;
  try {
    kept = JSON.parse(storage.get(KEY) ?? "null");
  } catch {
    kept = null;
  }
  const { quiet, muted } = isRecord(kept) ? kept : {};
  return {
    quiet: quiet === true,
    muted: Object.fromEntries(
      Object.entries(isRecord(muted) ? muted : {}).flatMap(([program, name]) =>
        typeof name === "string" ? [[program, name]] : [],
      ),
    ),
  };
}

export function setNoticeSettings(change: Partial<NoticeSettings>): void {
  storage.set(KEY, JSON.stringify({ ...noticeSettings(), ...change }));
}

/** Hears them changed, by this program or another. */
export function onNoticeSettingsChange(fn: () => void): () => void {
  return onLocalStorageKeyChange(KEY, fn);
}

/** Whether a notification is shown now. One that cannot wait (a battery about
 *  to be empty) breaks through Do Not Disturb, but not a program that is off. */
export function showsNotice(
  { quiet, muted }: NoticeSettings,
  program: string,
  urgent: boolean,
): boolean {
  return !Object.hasOwn(muted, program) && (!quiet || urgent);
}
