---
title: "Network becomes Neighbors — and stops being special"
date: 2026-08-05T12:50:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01WQL7Tk7AzhGgV5eXRrYUbw
tags: [naming, desktop, vfs, net-fs, multi-agent]
summary: >
  Renaming the peer-folder place from "Network" to "Neighbors" — path and all —
  and then, mid-flight, un-special-casing it: Home and Neighbors went from
  hard-coded desktop builtins back to standard alias files, reversing a
  decision this project had already made once in the other direction.
---

Yesterday's session gave the fabric its name: YoreNet. That immediately made
the leftover problem visible — the *place* where your peers' shared folders
appear was still called "Network", one word doing three jobs (the fabric, the
TCP/IP settings panel, and the browsable folder of people). The CLAUDE.md
naming rules even had a clause managing the ambiguity: "Filer's `/Network`
peer-folder UI keeps the label Network (a place, not the fabric)." A rule that
exists to disambiguate a word is a sign the word is wrong.

Eric's framing set the constraint: the desktop should feel like old-school
computers, but *slightly off* — a parallel universe. So "Network Neighborhood",
the obvious Win9x borrow, was disqualified for being the literal Microsoft
string. After a naming round (Vicinity, Precinct, Village, Grapevine…),
**Neighbors** won: one warm word that unmistakably gestures at the original
without being it, in the same register as Filer, Surf, and Buzz.

## Full send, four models

The initial plan was label-only — `/Network` looked load-bearing across ~30
files. Eric overruled: full send, path included. He also specified the
workflow: Sonnet agents do the work, Opus reviews, the coordinating model
takes the final pass.

The rename partitioned cleanly into two disjoint file sets — one agent on the
core (VFS mount, `net-fs/*`, desktop, Filer, places tree, sharing panel), one
on the periphery (executor and wine comments, usage scanner, `ping`/`mount`
tests, the wren stdlib, help docs, CLAUDE.md itself). The interesting work was
the scope *guard*, not the sed: Machines' per-VM "Network" section, Chirp's
"Network" firehose tab, the linux `.desktop` Network category, and the phrase
"Network Neighborhood" in a historical comment all had to survive untouched.

The Opus reviewer earned its keep with one catch neither worker made: the
desktop icon's dragged position lives in a localStorage blob under the key
`network`. Rename the key and every user who ever moved that icon silently
loses its position. The fix is one line — read `positions.neighbors ||
positions.network`, write the new key — but it's the class of bug that ships
clean through every gate and only shows up as a vague "huh, my icon moved."

## "Aren't those built-in special cases?"

Mid-verification, Eric asked the better question: why are Home and Neighbors
hard-coded desktop builtins instead of standard alias files?

The repo remembered why. Comments in `js/desktop/index.ts` and
`js/system-defaults.ts` document that Home *used to be* a standard alias at
`/Home/Desktop/Home` — and was deliberately converted to a builtin because the
alias showed up as a "phantom Home" row when browsing the Desktop folder in
Filer, and because users could drag it into odd places like `/Home/Home`
(there was still a cleanup sweep hunting that residue). This session reversed
that reversal, with eyes open: those two behaviors aren't bugs, they're what
"standard file" *means*. A real desktop's Network Neighborhood icon was a
thing you could see in the folder and throw away.

The conversion deleted more than it added:

- `homeSpec`/`neighborsSpec` builtins gone; only Yore Computer (no VFS
  identity) and Trash (section-managed) remain hard-coded.
- The anti-alias machinery — the "skip leftover Home alias" render filter and
  the phantom-`/Home/Home` sweep — gone, since it would now eat legitimate
  files.
- The seeds gained two alias records, delivered to existing profiles by a
  one-shot additive backfill rather than a seed-version bump (a bump *wipes*
  `/Home/Desktop` — destructive for two icons). The backfill also migrates the
  old builtin position blob into the new aliases' x/y, once, and never
  resurrects an alias the user deletes.

One piece genuinely improved by the move: the builtin's open handler used to
call `ensureNetworkForBrowse()` so opening the icon lazily dials YoreNet. A
standard alias can't carry app code, so the hook moved into the netFS
backend's `list()` — meaning *any* browse of `/Neighbors` (desktop, sidebar,
terminal `ls`) now dials, not just the one blessed icon. Generic beats
special-cased, again.

## The review catch that mattered

The second Opus review found the trap in that last move: the hook was wired
into `stat()` as well as `list()`. The desktop resolves every alias's target
at render time — which stats `/Neighbors` — so the new Neighbors alias made
**every desktop render, including boot, dial the fabric**. Same shape one
layer up: Filer's places tree eagerly lists each mount root just to decide
whether to draw a disclosure triangle, so merely *opening a Filer window*
would dial too. Both fixed: the hook fires on `list()` only, and the places
tree marks the netFS mount unconditionally expandable instead of probing it.

That bug is worth generalizing: a lazy side effect attached to a VFS read gets
triggered by every piece of UI that *looks at* the filesystem to decorate
itself. `stat` is not intent. `list` of the actual folder is intent.

## Verified, the paranoid way

Per this repo's standing rule, "a window painted" proves nothing — so the
final pass drove the real app headless against both revs: boot state stays
`offline` with no connect toast (the auto-dial fix, confirmed), Home and
Neighbors render as aliases (arrow badge, `building-community` glyph — a
cluster of little pixel buildings, chosen over `map-pin-home` and, sadly,
`castle`), the Desktop folder shows all seven items including the two new
rows, and double-clicking Neighbors opens Filer at `/ Neighbors` and brings
the network online.

![The desktop before: Network, a builtin with the server glyph](assets/network-becomes-neighbors/before-desktop.png)

![The desktop after: Neighbors, a standard alias wearing building-community](assets/network-becomes-neighbors/after-desktop.png)

![Filer browsing the Desktop folder: Home and Neighbors are just files now](assets/network-becomes-neighbors/desktop-folder-aliases.png)

## Lessons

1. **A naming rule that exists to manage ambiguity is a rename request.** If
   the style guide needs a parenthetical to explain which "Network" this is,
   the word has failed.
2. **When reversing a documented decision, read why it was made first.** The
   phantom-Home comments turned "simple cleanup" into an informed trade — and
   pointed straight at the machinery that had to be deleted *with* the
   reversal, not left behind to eat the new files.
3. **Side effects on `stat` are landmines.** UI chrome stats everything,
   constantly, for reasons that have nothing to do with user intent. Attach
   lazy work to the operation that expresses intent.
4. **Renaming a persisted key is a data migration**, however cosmetic the
   diff looks. Grep for the old string in localStorage/IDB keys, not just in
   code.
