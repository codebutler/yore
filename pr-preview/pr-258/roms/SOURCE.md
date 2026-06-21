# Bundled homebrew ROMs

Starter games for the Retro app, seeded into `/Home/Games` at boot
(`seedGames()` in `js/system-defaults.js`, manifest-driven like the
Music/Movies/Documents libraries). **Only freely-redistributable
homebrew belongs here — never commercial ROMs**, whatever their
abandonware status. Each ROM ships with its license/readme text both
here and as a sidecar file in `/Home/Games` (Anguna's license makes
shipping the text a condition of redistribution).

| Game | System | Author | Distribution basis | Source |
| --- | --- | --- | --- | --- |
| Driar | NES | Adolfsson & Eriksson | CC BY-NC 3.0 (stated in `driar.txt`) | [retrobrews/nes-games](https://github.com/retrobrews/nes-games) |
| Super Boss Gaiden | SNES | Chrono Moogle & Dieter von Laser | Free homebrew release; retrobrews curation (no explicit license text) | [retrobrews/snes-games](https://github.com/retrobrews/snes-games) |
| Tobu Tobu Girl | GB | Tangram Games | MIT (code) + CC BY-SA 4.0 (assets) — `tobu-LICENSE.txt` | ROM: [gbdev/database](https://github.com/gbdev/database) (Homebrew Hub); upstream [SimonLarsen/tobutobugirl](https://github.com/SimonLarsen/tobutobugirl) |
| Anguna | GBA | Nathan Tolbert & Chris Hildenbrand | "May be distributed freely in binary form" with license text included — `anguna.txt` | [retrobrews/gba-games](https://github.com/retrobrews/gba-games) |
| Bottled | Genesis | cero | Free homebrew release; retrobrews curation (no explicit license text) | [retrobrews/md-games](https://github.com/retrobrews/md-games) |

The retrobrews collections are curated sets of homebrew approved for
free distribution; Super Boss Gaiden and Bottled rely on that curation
(their readmes carry no license grant of their own) — drop them if that
basis ever looks shaky.

## Adding a game

1. Verify the license permits binary redistribution (explicit text
   strongly preferred — check the game's readme/repo, not just where
   you downloaded it).
2. Drop `<rom>` + its license/readme `.txt` here, add a row to
   `manifest.json` (extension must be one the Retro app claims — see
   `SYSTEMS` in `js/apps/retro/manifest.js`).
3. Bump `GAMES_SEED_VERSION` in `js/system-defaults.js` so existing
   users get the new seed row.
