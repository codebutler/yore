# Setup wizard: Choose Components as a component tree

Approved mockup: an NSIS "Choose Components" page whose components sit in a
tree of groups, with a description box and a "Space required" line. Atlas
groups its street maps by year (one row per year, flat) and its all-year
discs under Extras. The installer knows nothing about Atlas or years.

## Shape

1. **Tree (generic, `sdk/gui/internal/widgets/tree.ts`).** A `TreeNode` may
   carry a leading checkbox — `check: "on" | "off" | "mixed"`, greyed with
   `checkDisabled` — and a dim right-aligned `detail` (a size). A click on the
   box, or Space on the selected row, reports `onCheck(id, on)`; the tree
   never changes the check itself (the program owns it). The box is a glyph
   (`checkbox`, `checkbox-on`, a new yore `checkbox-mixed`), so both renderers
   paint it. Space is claimed only while some row has a box. Regenerate the
   Wren bindings.
2. **Manifest.** `packages` entries take an optional `label` (the row's
   text; the registry title otherwise), `group` (a folder label) and
   `description` (the description box). `appPackages` carries them.
3. **Pure model (`apps/installer/components.ts`, bun-tested).** Rows in
   manifest order; consecutive-or-not packages of one group gather under one
   folder at the place its first member sits; ungrouped packages stay at the
   top level. Initial checks: required, installed (current or stale) and the
   preselected row. Locked: required, installed-current and unavailable
   (unpublished / host unreachable). A group is on, off or mixed from all its
   children; toggling it sets every unlocked child. Space required sums the
   checked rows that will download.
4. **Installer (`sdk/system/packages/internal/install.ts`).**
   `installAppCore` lists the app itself first (locked, "<App> (required)"),
   passes groups/labels/descriptions and a preselect, and never installs an
   unavailable row. `ensureDisc` of a disc that needs a fetch, owned by an app
   that groups its packages, opens the owner's whole tree with that disc
   preselected and answers its path (CancelError if it was unchecked). A
   current disc still mounts at once, and an ungrouped owner (Omnia) keeps
   its single-disc page. Add/Remove Programs and Atlas's Install buttons go
   through `ensureDisc`, so both get the tree.
5. **View (`apps/installer/view.ts`).** Header band with the app's pixel
   icon, intro line, "Select components to install:" beside the tree, the
   description box under it, "Space required" bottom left, Next reads
   "Install" on this page.
6. **Atlas manifest.** Every edition under "Street maps" (label = the year,
   description from the catalog's source and detail), every other disc under
   "Extras".

## Tests

`apps/installer/components.test.ts`: groups, ungrouped rows, a partial
check, group toggle skipping locked rows, required rows, stale rows, the
space sum, unavailable rows. `install.test.ts`: the app row, preselect,
unavailable rows never installed, cancel. Tree tests for the check events.
