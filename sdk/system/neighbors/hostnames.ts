// Random hostnames for the net-fs layer — what other peers see in their
// /Neighbors folder. Goes for the vibe of a kid in 2003 typing into the
// "Computer Name" field on the family Windows XP machine. No corporate
// product names (ThinkPad / PowerMac / Quadra) — those are what came
// printed on the case, not what a 12-year-old would write in. And no
// real people's names — picking a stranger's first name as your machine
// label is a privacy own-goal we don't want to inflict by default.
//
// Hostnames are always ALL CAPS and always multi-part. We compose them
// from household-PC pieces (descriptor / room / device / number) rather
// than gamer-tag pools, because the latter quickly drift toward Counter-
// Strike clan-tag territory.
//
// Patterns (always 2–3 pieces plus an optional number tail):
//   [ROOM]-[DEVICE]                    → BASEMENT-PC
//   [DESCRIPTOR]-[DEVICE]              → KIDS-COMPUTER
//   [DESCRIPTOR]-[ROOM]-[DEVICE]       → UPSTAIRS-OFFICE-PC
//   [...]-[NUMBER]                     → BASEMENT-PC-03, OLD-LAPTOP-99
//   THE-[ROOM]-[DEVICE]                → THE-BASEMENT-PC
//
// Math: ~14 descriptors × ~17 rooms × ~8 devices × ~11 numbers gives
// tens of thousands of distinct outputs in the most generative pattern,
// so collisions are rare at realistic peer counts. The net-fs layer also
// disambiguates remaining duplicates via a pubkey suffix in
// sdk/system/neighbors/internal/peer-names.js.

const DESCRIPTORS = [
  "UPSTAIRS",
  "DOWNSTAIRS",
  "MAIN",
  "OLD",
  "NEW",
  "BACK",
  "FRONT",
  "KIDS",
  "FAMILY",
  "HOME",
  "WORK",
  "BACKUP",
  "SPARE",
  "GUEST",
];

const ROOMS = [
  "BASEMENT",
  "BEDROOM",
  "KITCHEN",
  "OFFICE",
  "DEN",
  "LIVINGROOM",
  "ATTIC",
  "GARAGE",
  "STUDY",
  "LIBRARY",
  "PLAYROOM",
  "GAMEROOM",
  "MANCAVE",
  "SUNROOM",
  "DINING",
  "GUESTROOM",
  "LOFT",
];

const DEVICES = ["PC", "YORE", "COMPUTER", "DESKTOP", "LAPTOP", "MACHINE", "BOX", "RIG", "STATION"];

// Multi-machine disambiguators (2, 3) and short year tails (99–05).
// Kept to 1–2 digits — full-year tails ("BASEMENT-PC-2003") read more
// like a magazine ad than a hostname the kid would actually type.
const NUMBERS = ["2", "3", "4", "99", "00", "01", "02", "03", "04", "05"];

function pick<T>(arr: readonly T[]): T {
  const item = arr[Math.floor(Math.random() * arr.length)];
  if (item === undefined) throw new RangeError("Cannot choose from an empty list");
  return item;
}

const STYLES = [
  () => pick(ROOMS) + "-" + pick(DEVICES),
  () => pick(DESCRIPTORS) + "-" + pick(DEVICES),
  () => pick(DESCRIPTORS) + "-" + pick(ROOMS) + "-" + pick(DEVICES),
  () => pick(DESCRIPTORS) + "-" + pick(ROOMS) + "-" + pick(DEVICES),
  () => pick(ROOMS) + "-" + pick(DEVICES) + "-" + pick(NUMBERS),
  () => pick(ROOMS) + "-" + pick(DEVICES) + "-" + pick(NUMBERS),
  () => pick(DESCRIPTORS) + "-" + pick(DEVICES) + "-" + pick(NUMBERS),
  () => pick(DESCRIPTORS) + "-" + pick(DEVICES) + "-" + pick(NUMBERS),
  () => "THE-" + pick(ROOMS) + "-" + pick(DEVICES),
];

// Soft length cap — re-roll worst-case long composites like
// DOWNSTAIRS-LIVINGROOM-COMPUTER. ~22 chars keeps things readable while
// still letting common patterns through.
const MAX_LEN = 22;

export function randomHostname() {
  for (let i = 0; i < 8; i++) {
    const name = pick(STYLES)();
    if (name.length <= MAX_LEN) return name;
  }
  // Fallback: a guaranteed-short pattern. ROOM (≤10) + DEVICE (≤8) + '-'
  // tops out at 19 chars.
  return pick(ROOMS) + "-" + pick(DEVICES);
}
