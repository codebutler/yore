# Installed Wrench apps

**Implementation plan and architecture, 2026-10-12**

## Goal

A Wrench app is an editable YAML project installed as one `.wrap` file under
`/Apps`. Its project metadata, app entries, code, resources, and Markdown Help
live in that file. The same file launches from Filer and Start, opens in Wrench
for editing, and opens in Text as raw YAML. Clock, Calc, and the shipped Wrench
games use this model. Native apps stay native, and native game engines appear
under Legacy. Reaction Test is removed.

## Provider model

The app registry is the service shared by all apps. Boot initializes storage
and mounts, installs shipped files, discovers app files through one app-owned
service, then creates shortcuts and desktop UI. File decoders own their formats:

- **Native decoder:** reads TypeScript manifest rows carried by read-only
  virtual `.app`, wallpaper, saver, and settings files.
- **Wrap decoder:** parses editable `.wrap` YAML and yields one manifest per
  `project.app.entries` row. The YAML supplies the name, icon, category,
  search terms, launch target, claims, and Help location.
- **Droplet provider:** registers runnable user scripts from its existing
  script location. It does not install Wraps.

One installed-file session traverses `/Apps` and `/System`, checks app ID
ownership, updates the registry on file changes, and releases registrations
on shutdown. A failed startup unwinds earlier providers and can be retried.

The `/Apps` filesystem mount uses a generic union backend. Its lower layer
contains native virtual files; its upper layer contains versioned user files
stored in a private user filesystem subtree. Visible paths
remain `/Apps/...`; a Wrap has a durable inode and normal VFS edit events.
The mount rejects writes to lower-layer entries. Shipped Wraps are seeded
once as editable files. A hash lets an untouched shipped file receive source
updates while a user edit stays intact. A persisted installed-path list keeps
removed shipped files from reappearing on the next boot.

## File contract

`.wrap` is Wrench project YAML, version 11. `project` and
`project.app.entries` are its manifest. `resources` can hold `Help.md` as a
plain `text: |` block; binary resources use `base64`. One file can declare
multiple targets, such as a game window and wallpaper. Each target has a
stable app id. The Wrap file appears once in Filer; the game window target is
the default launch for shipped games.

A file under `/Apps` is installed by its location, not by a separate catalog
entry. Discovery rejects duplicate app ids. Invalid YAML removes the stale
Start entry and marks the file with an installation error, visible from its
Filer context menu. The user can repair the YAML in Text or Wrench. Existing
windows are closed when their installation becomes invalid or is removed.

Shared Wrench libraries continue to live in `/Home/Library/Wrench/Libraries`.
An installed Wrap resolves its imports from the VFS on launch. This is needed
for Solitaire and Hearts, which use Card Table Library.

## User flows

- **Filer:** double-click and the first context action launch a `.wrap`.
  Open With offers Wrench and Text. Version History is available for Wrap files.
  Delete uninstalls a Wrap with confirmation, because Trash is on another
  mount. Rename and move work within `/Apps`.
- **Wrench:** the launch dialog has New, Installed Apps, Existing, and Recent.
  Installed Apps queries `/Apps` and opens the selected file in place.
  Make App installs or updates a `.wrap` from a project. The resource editor
  edits Markdown Help as text and provides a preview.
- **Help:** the Help app lists installed Wraps with `Help.md` and reads the
  resource from the current file. Clock, Calc, and the Wrench games include
  their Help in YAML.
- **Start:** the menu lists installed Wraps with the icons and category from
  their YAML. Shipped games live under `/Apps/Games`; native game engines are
  listed in Legacy.

## Verification and delivery

1. Test project parsing and YAML round trips, derived manifests, the Apps
   mount, and Wrench's installed-project flow.
2. In the browser, check the Games folder, Start icons, Filer launch and Open
   With, Wrench Installed Apps and Help preview, Help listings, and Calc and
   Clock against the prior window screenshots.
3. Run `bun run lint`, `bun run format:check`, `bun run typecheck`, and
   `bun run test` before pushing.
4. Deliver the implementation in one PR.
