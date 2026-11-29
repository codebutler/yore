// The desktop-wide master volume and mute: persisted, pushed down to the
// platform's master gain, and mirrored on the `yore.audio` bus property the
// tray's volume control follows. The public setters are sdk/system/audio.ts.

import { storage } from "../../prefs/app-state.ts";
import { property as busProperty } from "../../bus.ts";
import { setMasterGainValue } from "../../../platform/audio.ts";
import { storageHostBound } from "../../../platform/storage-host.ts";

export const TOPIC_AUDIO = "yore.audio";

// Volume state lives here so the slider can adjust it before the AudioContext
// has been created (no audio plays until the user actually clicks ▶, but the
// slider is interactive immediately on page load).
function clampVol(v: number) {
  if (!Number.isFinite(v)) throw new RangeError("Volume must be finite");
  return Math.max(0, Math.min(1, v));
}
// The defaults until a host binds storage (this module may load first);
// restoreAudioPreferences() reads the stored values once it has.
const storageAtLoad = storageHostBound();
let desiredVolume = storageAtLoad ? clampVol(storage.getNumber("yore-volume", 0.8)) : 0.8;
let muted = storageAtLoad ? storage.getBool("yore-muted", false) : false;

// Bus property mirroring volume + mute state. Subscribers receive the
// full snapshot { volume, muted } on each change.
export const audioProp = busProperty(TOPIC_AUDIO, { volume: desiredVolume, muted });

function effectiveGain() {
  return muted ? 0 : desiredVolume;
}

// Push the restored preference down to the platform layer immediately, so a
// graph built later (by ANY consumer, including one that only imports
// sdk/platform/audio.ts) comes up at the user's volume rather than full scale.
setMasterGainValue(effectiveGain());

/** Reload after a session selects its storage host, including repeated native sessions. */
export function restoreAudioPreferences(): void {
  desiredVolume = clampVol(storage.getNumber("yore-volume", 0.8));
  muted = storage.getBool("yore-muted", false);
  setMasterGainValue(effectiveGain());
  audioProp.set({ volume: desiredVolume, muted });
}

export const volumeNow = () => desiredVolume;
export const mutedNow = () => muted;

export function storeVolume(v: number) {
  desiredVolume = clampVol(v);
  storage.setNumber("yore-volume", desiredVolume);
  setMasterGainValue(effectiveGain());
  audioProp.set({ volume: desiredVolume, muted });
}

export function storeMuted(m: unknown) {
  muted = !!m;
  storage.setBool("yore-muted", muted);
  setMasterGainValue(effectiveGain());
  audioProp.set({ volume: desiredVolume, muted });
}
