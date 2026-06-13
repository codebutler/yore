// Unit definitions — single source of truth shared by game.js
// (simulation), render.js (drawing), and the order panel (cost / hotkey).

export const UNITS = {
  infantry: {
    label: "Infantry",
    cost: 5,
    hp: 5,
    speed: 12 / 1000,
    width: 6,
    height: 14,
    hotkey: "1",
    weapon: { kind: "rifle", range: 60, cooldown: 600, damage: 2 },
  },
  engineer: {
    label: "Engineer",
    cost: 5,
    hp: 5,
    speed: 10 / 1000,
    width: 6,
    height: 14,
    hotkey: "2",
    weapon: null, // engineers don't fight
  },
  "missile-van": {
    label: "Van",
    cost: 8,
    hp: 10,
    speed: 14 / 1000,
    width: 22,
    height: 12,
    hotkey: "3",
    weapon: null, // pure radar jammer
    jamRadius: 600,
  },
  tank: {
    label: "Tank",
    cost: 4,
    hp: 8,
    speed: 8 / 1000,
    width: 24,
    height: 14,
    hotkey: "4",
    weapon: { kind: "cannon", range: 120, cooldown: 2000, damage: 12 },
  },
  "missile-launcher": {
    label: "Missile Launcher",
    cost: 3,
    hp: 6,
    speed: 9 / 1000,
    width: 18,
    height: 14,
    hotkey: "5",
    weapon: { kind: "aa-homer", range: 800, cooldown: 6000, damage: 6 },
  },
  "smart-missile": {
    label: "Smart Missile",
    cost: 8,
    hp: 1,
    speed: 80 / 1000,
    width: 10,
    height: 4,
    hotkey: "6",
    weapon: { kind: "homer", range: 1200, cooldown: 0, damage: 20 },
  },
};

export const UNIT_IDS = Object.keys(UNITS);
