// Random hostnames for the net-fs layer — what other peers see in their
// /Network folder. Goes for the vibe of a kid in 2003 typing into the
// "Computer Name" field on the family Windows XP machine. No corporate
// product names (ThinkPad / PowerMac / Quadra) — those are what came
// printed on the case, not what a 12-year-old would write in. Common
// real-world patterns from that era:
//
//   - FIRSTNAME + suffix: "TIM-PC", "TAYLORS-COMPUTER", "JAKE-PC"
//   - Family/role: "FAMILY-PC", "DADS-COMPUTER", "THE-JOHNSONS"
//   - Gamer handles: "REAPER", "NIGHTHAWK", "TURBOWOLF"
//   - AIM-style screen names: "xXshadowXx04", "skaterboi99", "pinkprincess21"
//   - Pet-style nicknames: "SPARKY", "BUDDY", "GIZMO"
//
// Collisions are handled by js/net-fs/peer-names.js (pubkey suffix on
// the rare duplicate), so we don't bolt a hex tail onto every name.

const FIRST_NAMES = [
  'TIM', 'BRANDON', 'JENNY', 'TAYLOR', 'KEVIN', 'AMANDA',
  'JOSH', 'ASHLEY', 'TYLER', 'MEGAN', 'JAKE', 'EMILY',
  'CHRIS', 'NICOLE', 'RYAN', 'STEPHANIE', 'DEREK', 'COURTNEY',
  'MIKE', 'BRITTANY', 'SETH', 'KAYLA',
];

const SURNAMES = [
  'JOHNSONS', 'SMITHS', 'MILLERS', 'BROWNS', 'DAVISES',
  'WILSONS', 'GARCIAS', 'MARTINS', 'ANDERSONS', 'THOMPSONS',
];

const FAMILY_ROLES = [
  'FAMILY-PC', 'HOME-PC', 'KIDS-PC', 'DADS-COMPUTER',
  'MOMS-COMPUTER', 'THE-COMPUTER', 'BASEMENT-PC', 'LIVINGROOM-PC',
];

const GAMER_TAGS = [
  'REAPER', 'PHOENIX', 'NIGHTHAWK', 'TURBO', 'BLAZE', 'VENOM',
  'HAVOC', 'DRAGON', 'CYBERWOLF', 'DARKLORD', 'SHADOWFAX',
  'IRONMAN', 'WARMACHINE', 'GHOSTRIDER', 'STORMBREAKER',
];

const PET_NAMES = [
  'SPARKY', 'BUDDY', 'MAX', 'COOPER', 'BANDIT', 'GIZMO',
  'WHISKERS', 'NIBBLES', 'ROCKET', 'PEPPER', 'BISCUIT', 'TIGGER',
];

// AIM-style cores. Kept somewhat short so the final name with a 2-digit
// suffix still fits the classic Windows 15-char hostname budget.
const AIM_CORES = [
  'xXshadowXx', 'skaterboi', 'pinkprincess', 'bluedragon',
  'guitarhero', 'spacecadet', 'cyberkid', 'iceprincess',
  'darkangel', 'redfox', 'wildcat', 'mooncatcher',
  'firestorm', 'thunderbolt',
];

const SUFFIX_HINTS = ['', '-PC', '-COMPUTER', 'S-PC', 'S-COMPUTER'];

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function twoDigits() {
  return String(Math.floor(Math.random() * 99) + 1).padStart(2, '0');
}

// Style functions — picked weighted by entry repetition in the list
// below. FIRSTNAME-PC variants get the most weight because that's by
// far the most common pattern in the wild.
const STYLES = [
  // FIRSTNAME-PC, FIRSTNAMES-PC, FIRSTNAME-COMPUTER, etc.
  () => pick(FIRST_NAMES) + pick(SUFFIX_HINTS.filter(Boolean)),
  () => pick(FIRST_NAMES) + pick(SUFFIX_HINTS.filter(Boolean)),
  () => pick(FIRST_NAMES) + pick(SUFFIX_HINTS.filter(Boolean)),
  // Family / role
  () => pick(FAMILY_ROLES),
  () => 'THE-' + pick(SURNAMES),
  // Gamer handle, sometimes with a number tail
  () => pick(GAMER_TAGS),
  () => pick(GAMER_TAGS) + twoDigits(),
  // Pet-style name on its own
  () => pick(PET_NAMES),
  // AIM-style screen name with year/number tail
  () => pick(AIM_CORES) + twoDigits(),
];

export function randomHostname() {
  return pick(STYLES)();
}
