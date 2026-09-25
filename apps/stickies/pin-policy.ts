// Pin + task-button flags stay paired. Mount seeds both (`sticky` +
// `noTaskButton`); unpinning must clear both or `showsInTaskbar()` stays
// false forever — the note never gets a desktop task button or a mobile
// switcher row.

export function stickyPinFlags(pinned: boolean): {
  pinned: boolean;
  taskButtonHidden: boolean;
} {
  return { pinned, taskButtonHidden: pinned };
}

export function applyStickyPin(
  win: { applyFrameState(patch: { pinned: boolean; taskButtonHidden: boolean }): unknown },
  pinned: boolean,
): void {
  win.applyFrameState(stickyPinFlags(pinned));
}
