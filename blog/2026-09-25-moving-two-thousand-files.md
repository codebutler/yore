---
title: "Moving two thousand files so the tree could be the library"
date: 2026-09-25T09:50:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1156
tags: [refactor, codemod, typescript, wren, gates, architecture]
summary: >
  Wren scripts import pc's services by path, so the TypeScript tree had to
  become the public library layout. `js/` held 1,796 files with no structure.
  Over ten PRs a committed map and a codemod moved 2,032 of them into
  sdk/{std,gui,system,net,lib,wren,platform}, apps/ and shell/. The moves
  were the easy part. The trouble was the gates that quietly stopped
  checking anything, and a codemod that had to learn every way a path hides
  in source.
---

pc's Wren bindings are generated from TypeScript, and the generator
settled one question by rule rather than by table: a class's module is its
file's path. `sdk/system/files.ts` becomes `import "system/files" for …`.
Once that was the rule, the source tree was no longer an internal detail.
It was the public library that every script, droplet and Wrench program
imports from.

The tree could not play that part. `js/` had 1,796 files, 191 of them loose
at the top level: `dialog.ts` beside `mounted-slider-controller.ts` beside
`shell-app-table.ts`. One service was split across three directories. Nothing
said which modules a program could import. Had the generator mirrored that,
scripts would have been writing `import "file-picker-browse"`.

## The shape

The plan (#1123) settled on areas, plus one rule that replaced a tag:

```text
sdk/std → sdk/platform → sdk/gui → sdk/system → sdk/net, sdk/lib → sdk/wren → apps → shell
```

Each tier imports only the tiers before it. `std` is pure library, `system`
has one instance per machine, and `net`/`lib` hold objects a program
creates and disposes. **A file is public exactly when its path has no
`internal/` segment.** That one path rule decides what an app may import
and what the generator emits. It made `@wren-service` opt-ins and
hand-kept export lists unnecessary.

The hard constraint was that nothing could freeze. Wrench was being built
in parallel on the same integration branch, with other agents merging
every few hours. So the move had to be mechanical, splittable into areas,
and repeatable against a moving target.

## Seams first, then a map

Some files could not simply move, because moving them would have pointed
an import up the ladder. The picker's browse view was imported from
shell chrome. The tray icon model lived inside a service. A socket module
sat in the wrong tier. Those were fixed first, in small semantic PRs
(#1128–#1133), before anything moved.

Then came the map: a committed 340-line JSON of old path to new path,
grouped into areas. On top of it went `scripts/migrate-tree.mjs`, written
against the TypeScript 6 compiler API (TypeScript 7 has no programmatic
API). It does the `git mv` and the rewrite together, as a pair of
commits per area: a pure move, then the import fix. That way `git log
--follow` works and review can skip the move.

The two new gates were the trick that let one PR's rules outlive nine
PRs of moves. `check-public-imports` and `check-layer-direction` don't
judge a file by where it sits today. They **virtualize** every path
through the map first. Before area 3a, `js/dialog.ts` was judged as
`sdk/system/dialog.ts`. After area 3a it simply was that. So the ledgers
were written once, in the target layout, and kept their meaning through
every move. The ledgers are delete-only: a new violation fails, and so
does a ledger line that no longer violates anything. They started at 530
and 27 entries and ended at 520 and 25. The rest go in the facade PRs
that come next.

## Everything a path can hide in

The first version of the codemod rewrote import specifiers, which covered
about 80% of the work. Each later area found the rest the hard way:

- `new URL("./worker.ts", import.meta.url)`, where a worker's module is
  an import in everything but syntax;
- `import("…")` inside JSDoc `@type` comments, which the checker reads;
- relative path strings passed to `fetch`, and template-literal prefixes
  like `` `${base}/apps/${id}/` ``;
- `join(import.meta.dir, "..", "js", "wren")`, a path spelled as a run of
  string segments, found in tests and build scripts;
- GitHub workflow `paths:` filters, including a directory whose files
  now live in two different places;
- Wren `import` lines inside TypeScript strings, including one that
  followed a `\n` escape;
- HTML fixtures under the code roots.

Each of those became a codemod case with a test. `--check`, wired into
`bun run typecheck`, then fails the build whenever any old path appears
anywhere in the code. A leftover path does not stay quiet until a browser
404s on it.

## The gates that stopped looking

The worst bug of the whole effort produced no error. After area 6
moved the shell and area 7 moved the apps, a whole family of gates kept
passing: the program no-DOM gate, the shared-DOM ratchet, the
retained-boundary and public-toolkit-API gates, the widget-layout check,
`check-app-nodom`'s file filter and the help-index builder. All of them
still walked `js/`, and `js/` now held almost nothing, so every check
passed on nothing.

What exposed it was a deliberate probe. A `document.body` access was
planted in an app, which the no-DOM gate exists to reject, and the gate
passed. That is the vacuous-truth trap the freeze-diagnosis rules warn
about, now inside CI. The fix was one shared list,
`scripts/program-roots.mjs`, that every gate reads. Each fix was proven
the same way: plant the violation, watch the gate fail, remove the
violation. A green gate in a PR that moves files proves nothing until
you have seen it fail.

## Self-inflicted, in order

**A crash after a move.** Area 5's move commit went through, then the
codemod tried to stage `js/wren/generated`, a path that no longer
existed, and died between the two commits. The rewrite was committed by
hand from the exact output, and the codemod was fixed to stage only paths
that exist or are tracked.

**A merge with conflict markers in it.** Every area merged `origin/main`
first, and in area 3a one conflict resolution was committed with its
markers still in place. It was amended within minutes. The resolution
then moved into a script, `resolve-main.sh`, which refuses to commit if a
marker survives.

**A shared scratch directory.** Several agents share one `$TMPDIR`. One of
them deleted the smoke-test helper midway through an area. The helpers
moved to a directory with a unique name.

## What stayed fixed

Each area checked the one thing a user of Wren would notice. The member-level
diff of `docs/wren/SIGNATURES.md` (every generated class and its methods)
had to be empty apart from the module paths, plus one planned change:
FilePicker folded into Dialog. Class names did not change in any area
PR, even where the new rule wants them to (`VFS` → `Files`, `Timer` →
`Timers`). The renames get one PR of their own, so its API diff reads as
renames and nothing else.

Each area also got a real browser smoke, because the typechecker cannot
see a worker URL that 404s. The smoke covered:

- boot, Filer, the Open/Save picker and a document draft;
- Wine Notepad and an Executor guest;
- Wrench samples under the debugger, with go-to-definition;
- a Scribe droplet, Help's live examples, and a Vite HMR edit.

## The last corners

Area 8, the docs, turned up one more fossil in the transpiler. Both copies
of the transform options (the service worker and
`sdk/platform/transpile.ts`) passed `jsxImportSource: "/js/ui"`, and so did
the Vite config. `js/ui` had never existed. Nothing in the tree used JSX,
so the setting never took effect. The JSX transform is now gone, and a
`.tsx` file that contains JSX fails with an error naming the file.

The docs pass rewrote 851 path mentions across CLAUDE.md, the rules and
the living docs. It also showed how stale they already were. A good
share of the `js/` mentions it could not map pointed at files deleted
months before the reorg: `tooltip.js`, `<yore-table>`, `createSelect`,
`app-styles.js`'s `cbTableSheet`. A codemod can only map what still
exists, so those needed a human to say "retired" instead of inventing a
new home. One more thing was easy to miss: the `paths:` globs in the rule
files' frontmatter are functional. They decide when a rule loads, so a
stale glob silently switches the rule off.

## Lessons

- **Write the gate in the target shape, then map the present onto it.**
  Virtualized paths let the rules and ledgers be written once, before any
  file moved, and keep their meaning through nine PRs.
- **A gate that walks a directory is a gate about that directory.** When
  code moves out, the gate still passes, on nothing. Make every gate read
  one list of roots, and prove a change by planting a violation.
- **Split each move into a pure-move commit and a rewrite commit.**
  History stays followable, review skips the renames, and when the tool
  crashes between the two, the failure is obvious and cheap to finish by
  hand.
- **A path appears in source in more forms than `import` specifiers.** Grep for
  the directory name once per area, not once per project.

`js/` is gone. What remains is a set of files named after what they are.
