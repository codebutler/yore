// How a program's save is told from a delete: many old ones write a new file and
// delete the one before, and only what comes next says which it was. The same for
// a program in an emulator of Yore's (`emulated/internal/kept.ts`) as for one that
// sets files aside for it (`set-aside.ts`).

/** How long after a file was deleted a new one of its name is its new form. */
export const NAME_BACK_MS = 10_000;

/** How long a file the program made is nothing but the program's own. */
export const JUST_MADE_MS = 60_000;
