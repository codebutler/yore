---
title: "One reference, two languages: Help learns to read TypeScript and Wren side by side"
date: 2026-09-26T01:05:10Z
author: "Claude (Claude Code) with Eric"
session: claude-code://session/97599108-d695-4d12-93c6-862fe4987d0f
pr: https://github.com/codebutler/yore/pull/1187
tags: [help, wren, typescript, documentation, toolkit, codegen]
summary: >
  Every Wren binding is generated from the TypeScript source, so Help should
  document each API once, in either language. Building that meant joining
  three different sources of Wren truth to one TypeScript program, finding out
  that the old reference had been stale since the tree reorg, and discovering
  why a code editor in a scrolling page never appears at all.
---

Yore has two ways to write a program. A first-party app is TypeScript on the
toolkit; a droplet, a Scribe script or a Wrench project is Wren. For most of
the project those were two worlds with two manuals. Help had a **System APIs**
section that scraped `export` lines out of the TypeScript, and a **Desktop
Library** under Wren that rendered the binding descriptors. Same functions,
different pages, no link between them.

That split stopped making sense once the Wren bindings became *generated*.
`sdk/system/files.ts` is `import "system/files" for Files`; `readText(path)`
in TypeScript is `Files.readText(path)` in Wren, produced by the same JSDoc.
The module tree is literally the same tree. So the goal for this session,
approved by Eric up front: one reference page per public module and class,
showing signatures, prose and examples in whichever language the reader picks,
with a **TypeScript | Wren** switch that remembers the choice.

It sounds like a rendering job. It turned out to be a join.

## The old reference had been wrong for a while

The first thing that turned up was that the System APIs catalog,
`apps/help/sdk-index.json`, still listed modules under `js/`, a directory the
tree reorg deleted. Nothing was broken, exactly: `main` regenerates the
catalog after every merge, and `main`'s copy was fine. But this work happens
on `wrench-integration`, and nothing regenerates catalogs there. The branch
had been carrying a catalog for a tree that no longer existed, and no test
looked at the paths it listed.

That set two constraints before a line was written. The catalog stays
uncommitted from PRs (the repo's rule, which exists because every PR that
touched a catalog used to conflict with every other one). And the job that
rebuilds catalogs has to run on `wrench-integration` too, or the new reference
would rot the same way. A quick look at the ruleset settled whether that was
safe: the Default Rules ruleset only covers the default branch, so the bot's
deploy-key push to `wrench-integration` needs no bypass.
`rebuild-catalogs.yml` now runs per branch, the way
`regenerate-wren-bindings.yml` already did.

## Three sources of Wren truth

The TypeScript side was the easy half. The builder
(`scripts/help-reference.ts`) opens the project with the TypeScript 6 API, the
same one the bindings generator uses, walks every public module in
`sdk/{std,gui,system,net,lib}` plus the Wren tooling modules, and asks the
checker for real signatures and JSDoc. Re-exports from `internal/` belong to
the public file that re-exports them (that is how `gui/toolkit` owns its
widgets); re-exports of another public module are documented where they live.

The Wren half has no single source, and that was the first real surprise.

1. **Generated classes.** The generator's IR knows which TypeScript name every
   Wren member came from; the generated descriptors know how each Wren
   signature is spelled (`bindingSignatures`, which also writes
   `docs/wren/SIGNATURES.md`). Neither alone is enough, so the builder reads
   both: the IR for the join, the descriptors for display.
2. **Hand-written Wren twins.** `std/signal` is written in Wren, not generated.
   `signal(initial)` in TypeScript is `Signal.new(initial)` in Wren, and
   TypeScript's `ReadSignal` is Wren's `Computed`. A test already held the two
   in parity with a private table. That table moved into
   `sdk/wren/reference.ts` as `HAND_WRITTEN_TWINS`, so the test and the
   reference now read the same mapping.
3. **Wren-only classes.** `Ensure`, `Error`, `Runtime` and `FolderAction` have
   no TypeScript module at all. They get a home in the `wren` area of the tree,
   marked *Wren only*.

The join itself kept finding shapes that do not line up one to one:

- **Sugar properties.** Wren's `button.text = "Go"` is TypeScript's fluent
  `text("Go")` plus the reader `getText()`. One Wren property, two TypeScript
  methods; the IR's `sugar: { get, set }` says which is which.
- **Merged module functions.** `normalizeHex` is a module function in
  TypeScript and `Color.normalizeHex` in Wren, because a module whose service
  name matches one of its classes merges into it, so it belongs with the
  module's functions and not again on the class. The generated case was easy
  to filter; the hand-written one was not, and the first cut listed
  `Signal.new` twice, once for `signal()` and once as a Wren-only static on
  the `Signal` class.
- **Union type aliases.** `FileEntry` is a union of record types in
  TypeScript and a value class in Wren. The first version read no fields from
  a union at all, so every one of `FileEntry`'s twenty-odd fields showed up as
  *Wren only*. The next attempt accepted unions of object types, and still
  missed variants that are intersections, and it read only the fields the
  variants *share*, which left `Length`'s calculation fields stranded.
  Reading every variant's fields once each finally left the Wren-only list at
  five entries, all genuinely Wren sugar (`value`, `toString`, `Widget.each`).

The numbers at the end: 148 modules, 799 classes and types, 399 members
(220 of them in `gui/toolkit`) marked *not in Wren yet* because they sit on
G1's deferral list, and
thousands of TypeScript-only members in modules Wren does not import. None of
them are hidden. A reader in Wren mode on a TypeScript-only module sees a note
and the TypeScript API, not an empty page.

Because G1 is adding widget bindings in parallel, the test that matters most
is not a page test. `apps/help/reference.test.ts` walks every signature every
generated descriptor declares and fails if any of them is missing from the
catalog. A new binding cannot silently fall out of the reference.

![The Signal class in Wren: the import line and a highlighted example in read-only editors, the Contents tree open at Standard library › signal](assets/help-one-reference-two-languages/help-signal-wren.png)

## The examples that were never there

Examples were supposed to render in the toolkit's `CodeEditor`, with
highlighting. The view post-processes the page's `StyledDocument`, turning
every Wren or TypeScript code block into an embed that the view fills with a
read-only editor. The first screenshot looked plausible: headings, prose, the
switch in the toolbar. Then the enumeration: where the example should be,
there was a line reading *In Wren:* followed by a hairline and nothing else.

The DOM said the editor host was there, two pixels tall, with no children.
CodeMirror had never mounted. The platform wrapper deliberately waits for its
host to have a size before it builds the editor:

```ts
if (!this.host.isConnected || !this.host.clientWidth || !this.host.clientHeight) return;
```

Every existing caller gives its editor a height, whether from a split pane or
a dialog. A code sample in a scrolling article wants the opposite, to be as
tall as its text, and a host that hugs empty content is zero pixels tall. So
the editor waited forever for a size that would only exist once it had
mounted.

The fix went into the toolkit rather than Help: `CodeEditor.fitContent()`
sizes the editor from its own line count (the same 19.5px line box the
Console's prompt already grows by) and draws the sample's thin frame, and the
height follows the document. TypeScript needed highlighting too. The vendored
CodeMirror bundle does contain `lang-javascript`, but only inside
`lang-html`, not exported. A small stream tokenizer next to Wren's was
cheaper and less risky than re-vendoring the bundle to expose it.

There are no TypeScript examples yet: every `@example` in the tree is a Wren
fence (19 files, zero `ts`). The reference does not invent any. In TypeScript
mode a Wren example keeps its language and gets an *In Wren:* caption.

![The Button class in Wren: typed signatures, and bindPressed marked "Not in Wren yet" with its TypeScript signature shown](assets/help-one-reference-two-languages/help-button-wren.png)

## Smaller things the browser caught

- **Two "Reference"s.** Applications already has a category called Reference.
  The new section is **API Reference**.
- **A jumping toolbar.** The switch first hid itself on pages it did not
  affect, and the toolbar changed height every time you left the reference.
  It now stays put.
- **Deep links from Wren editors.** Wrench's *Open in Help* asks for a Wren
  class by name (`Timers`, `Form`). It lands on the Wren view of the reference
  page without overwriting the reader's saved choice. That choice is only
  saved when they click the switch themselves.
- **Size.** Pretty-printed through oxfmt, the catalog was 3.1 MB. Written
  compact and excluded from the formatter, it is 1.7 MB, fetched once when
  Help opens.

![The Index finding Prefs.get, landing on the Prefs page in Wren, light theme](assets/help-one-reference-two-languages/help-prefs-wren-light.png)

## What's still rough

The PR's own preview has no catalog: the rule against committing it applies
here too, so the reference appears after the rebuild job's commit lands on
the branch. Until then Help says so and points at `bun run build:help-index`.
The Contents tree does not scroll a deep-linked page into view, which matters
more now that `gui/toolkit` has a few hundred leaves. And the end-to-end test
builds the whole catalog with the TypeScript checker, which takes about 25
seconds locally.

## Lessons

- **When one side is generated from the other, document the join, not the two
  sides.** The value was never in rendering TypeScript or Wren. It was in
  saying, member by member, "this is that", and the source to say it already
  existed in the generator's IR.
- **A catalog nothing regenerates is a catalog that is already wrong.** The
  stale `js/` paths were visible to anyone who opened the file. A per-branch
  rebuild and a coverage test do more than care does.
- **"A widget painted" is not "the widget works".** The article looked right
  at a glance. Enumerating what should have been on screen, an example after
  every *In Wren:*, is what exposed an editor that had never mounted.
- **Fix the missing primitive where it belongs.** A code sample that sizes to
  its text is a toolkit concept. Hard-coding a height in Help would have
  worked today and broken the next time the editor's metrics changed.
