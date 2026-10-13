---
title: "Eight games, two launch targets, one project each"
date: 2026-10-12T02:21:43Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq"
tags: [wrench, games, wallpaper]
summary: >
  The remaining TypeScript Beta games moved into eight editable Wrench projects,
  including the games that run both in a window and across the desktop.
---

The last Beta games were a mixed collection. Reversi and Pinball lived in
windows. Arkanoid, Invaders, Chomp, Mines, and Walls also used the desktop as
their playfield, treating its windows and icons as obstacles. A useful Wrench
conversion had to carry those two launch targets in each project's own source.

The eight projects now ship as examples and as the built-in games. Their Wren
code owns the rules, drawing, input, and state. The wallpaper forms use
`Screen.obstacles()` and desktop pointer hooks, so the same project can place a
canvas in a window or paint behind ordinary desktop controls. The TypeScript
game implementations and their painter workers are gone.

![Mines revealed around desktop icons and the Trash, with numbers across the open cells](assets/eight-games-in-wrench/mines-desktop.png)

There were two migration traps. The example folder is seeded once per profile.
Adding files to the catalog alone would have left existing users without the
new projects. Bumping its version was not enough either: a broad reseed would
restore examples a user had deleted. Version 4 adds only the eight new game
files to older profiles and leaves existing files and edits in place. The
seeder also now receives storage through its caller, keeping the app on the
public SDK boundary.

The second trap was a game that looked alive and then stopped. Invaders painted
and accepted a shot in the short Wren test, but its first bomb arrived after
0.9 seconds. That path tried to index a lazy `WhereSequence` as though it were
a list. A longer browser run exposed the runtime error. Materializing the
living aliens with `.toList` fixed it, and the acceptance test now runs past
the first bomb. The visual pass also caught missing alien frame variants, which
now alternate as the fleet moves.

![Invaders continuing to march over the desktop after its first bomb](assets/eight-games-in-wrench/invaders-desktop.png)

The review found smaller rule errors as well. Walls had included permanent
walls in its captured-area numerator but excluded them from the denominator,
allowing premature level clears. Its percentage now counts captured cells
only. Mines' desktop controls were checked with real left and right clicks:
the first opens a safe region, and the second flags an unrevealed cell without
opening the desktop menu.

Each sample compiles and runs through Wrench's test VM. The browser check was
the decisive part: a painted window proved only that startup worked; a timed
game event and desktop input proved the conversion could keep playing.
