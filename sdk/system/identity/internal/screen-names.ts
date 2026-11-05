// Screen-name autogen. Period-correct adjective + noun + 2-digit year
// patterns like "XtremeSk8r97", "DarkAngel02", "Cheech4209".
//
// Shared, browser-free leaf module: the boot login, Buzz sign-on, and
// Mail identity all seed a default screen name from here. Hoisted to the
// top level (out of apps/buzz/) so consumers don't reach across the
// app boundary — see CLAUDE.md "No cross-app imports".

const ADJ = [
  "Xtreme",
  "Dark",
  "Cool",
  "Punk",
  "Skater",
  "Sk8r",
  "Crazy",
  "Funky",
  "Hyper",
  "Silly",
  "Sleepy",
  "Wicked",
  "Sneaky",
  "Mighty",
  "Tough",
  "Lonely",
  "Lucky",
  "Rad",
  "Trippy",
  "Hazy",
  "Loud",
  "Quiet",
  "Sweet",
  "Salty",
  "Spicy",
  "Frosty",
  "Sunny",
  "Stormy",
  "Foxy",
  "Tipsy",
];

const NOUN = [
  "Angel",
  "Devil",
  "Ninja",
  "Pirate",
  "Wizard",
  "Robot",
  "Dragon",
  "Phoenix",
  "Tiger",
  "Wolf",
  "Panda",
  "Falcon",
  "Raven",
  "Shark",
  "Ghost",
  "Vampire",
  "Goblin",
  "Cowboy",
  "Samurai",
  "Hacker",
  "Punk",
  "Rocker",
  "Surfer",
  "Skater",
  "Gamer",
  "Diva",
  "Princess",
  "Knight",
  "Jester",
  "Bandit",
];

const SUFFIX_TEMPLATES = [
  () => "",
  () => String(Math.floor(Math.random() * 100)).padStart(2, "0"),
  () => String(Math.floor(Math.random() * 100)).padStart(2, "0"),
  () => String(Math.floor(1980 + Math.random() * 25)).slice(-2),
  () => String(Math.floor(Math.random() * 10000)),
  () => "XO",
  () => "xX",
];

function pick<T>(arr: readonly T[]): T {
  const item = arr[Math.floor(Math.random() * arr.length)];
  if (item === undefined) throw new RangeError("Cannot choose from an empty screen-name list");
  return item;
}

export function autogenScreenName() {
  const adj = pick(ADJ);
  const noun = pick(NOUN);
  const suf = pick(SUFFIX_TEMPLATES)();
  // Occasionally throw an "Xx" prefix/suffix wrap, very classic chat clients.
  if (Math.random() < 0.08) return `xX${adj}${noun}Xx`;
  return `${adj}${noun}${suf}`;
}
