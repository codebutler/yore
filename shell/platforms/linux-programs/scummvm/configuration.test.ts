import { expect, test } from "bun:test";
import { firstSettings, fromBrowser, gamesIn, optionsOf, withoutGame } from "./configuration.ts";

const FOLDERS = { shipped: "/usr/lib/yore/games", games: "/home/a/Games" };

const BROWSER = `[scummvm]
savepath=/saves
themepath=/data
gui_theme=scummremastered

[sky]
engineid=sky
gameid=sky
description=Beneath a Steel Sky
path=/games/sky

[keymapper_x]
a=b

[monkey-1]
gameid=monkey
engineid=scumm
description=Monkey (DOS)
path=/vfs/Monkey Island
`;

test("the games of the browser's ScummVM are found on this computer", () => {
  const text = fromBrowser(BROWSER, FOLDERS);
  expect(gamesIn(text).map(({ id, name, place }) => [id, name, place])).toEqual([
    ["sky", "Beneath a Steel Sky", "/usr/lib/yore/games/sky"],
    ["monkey-1", "Monkey (DOS)", "/home/a/Games/Monkey Island"],
  ]);
  expect(text).toContain("gui_theme=scummremastered");
  expect(text).not.toContain("/saves");
  // Once is enough.
  expect(fromBrowser(text, FOLDERS)).toBe(text);
});

test("a game that is removed takes only its own section along", () => {
  const text = withoutGame(BROWSER, "sky");
  expect(gamesIn(text).map(({ id }) => id)).toEqual(["monkey-1"]);
  expect(text).toContain("[keymapper_x]\na=b");
});

test("the first settings have the games that came along", () => {
  expect(gamesIn(firstSettings("/g", [{ id: "queen", label: "Queen" }]))).toMatchObject([
    { id: "queen", name: "Queen", place: "/g/queen" },
  ]);
});

test("ScummVM is told what was changed, and nothing else", () => {
  expect(optionsOf({})).toEqual([]);
  expect(
    optionsOf({ fullscreen: true, subtitles: false, "music-volume": 100, "music-driver": "--x" }),
  ).toEqual(["--fullscreen", "--music-volume=255", "--no-subtitles"]);
});
