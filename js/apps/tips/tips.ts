// The rotating "Did You Know…" tip copy. Pure data — keep this file free of
// imports so editing the tips never touches the view.

// Deterministic "tip of the day" index: everyone sees the same tip on a given
// calendar day, and it advances by one each day. Pure — takes the date and the
// tip count so it stays headless-testable. Uses the date's calendar fields (via
// UTC to avoid DST hour drift) as a stable day number, then wraps into range.
export function tipIndexForDate(date: Date, count: number): number {
  if (count <= 0) return 0;
  const dayNumber = Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000,
  );
  return ((dayNumber % count) + count) % count;
}

export const TIPS = [
  "Using Chrome 152+? Turn on “HTML in canvas” (or CanvasDrawElement) to unlock permanent desktop/window canvas hosts — richer genie, cube, and taskbar previews without the reparent blink.",
  "There's a real Linux kernel running inside this computer — open the Linux app and your whole filesystem is waiting at /mnt/yore, shared over 9P.",
  "The Terminal isn't a toy: it's a genuine shell running WebAssembly coreutils directly over your real files.",
  "Mail, Chirp, Wire and the messengers all run on YoreNet — messages and files hop straight between machines, with no server in the middle.",
  "Open a document in Text or Paint, share its link, and a friend can edit it live alongside you in real time.",
  "DOOM, ScummVM, DOSBox, TIC-80 and a rack of retro consoles all run natively here — drop in a ROM and play.",
  "The Machines app boots whole guest operating systems in a virtual x86 PC, right inside a window.",
  "Butler is an AI assistant that runs entirely on your own machine — ask it a question, or just tell it to open an app for you.",
  "Automate the whole system: write a Wren script in Scribe, or drop one into Library › Scripts to add your own commands.",
  "Every file keeps its own version history automatically — right-click any document to travel back to an earlier draft.",
  "Double-click an .iso to mount it like a real CD, then visit Add/Remove Programs to install extra software on demand.",
  "Omnia is an offline time capsule: the complete 1911 Encyclopædia Britannica and Webster's 1913 dictionary, no connection needed.",
  "Build a site in Weave and actually host it from this computer — Settings → YoreNet → Web Site even shows its live request log and storage.",
  "Drop an alias into Library › Startup and it opens automatically every time you log on — exactly how this very window greeted you.",
];
