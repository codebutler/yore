# Architecture & Development

## How it fits together

Yore's apps are TypeScript modules built with **YoreUI**, a shared widget
toolkit (`sdk/gui/`). The desktop shell and apps talk to shared services and
rendering contracts, backed by pluggable **DOM** and **Skia** renderers and
browser or native host adapters (`sdk/platform/`). WebAssembly powers the
emulators, OS compatibility layers, language runtimes, and media engines.

```text
index.html, boot.js  browser entry and service-worker bootstrap
sw.js                production TypeScript transpilation and isolation
vite.config.mts      development server and app hot reload
dev-server.py        production-shaped local server
apps/<name>/         app manifests, views, state, and help
shell/               desktop startup, app catalog, taskbar, file manager, platform roots
sdk/
  std/               pure utilities: signals, time, search, parsing
  gui/               YoreUI widgets, layout, menus, and input policy
  system/            apps, files, documents, audio, identity, and other services
  net/               networking and collaboration objects
  lib/               shells, history, emulator support, and other libraries
  wren/              Wren runtime, language tools, and generated bindings
  platform/          renderers (DOM + Skia) and browser/native host implementations
vendor/              vendored engines and third-party dependencies
img/                 icons, cursors, and clipart
blog/                development stories, also readable in Beacon
docs/                designs, setup guides, and implementation notes
scripts/             development tools, checks, and native dependency builds
```

### Apps & Wrench

Apps load lazily via dynamic imports. Their manifests declare how they appear
in the desktop, which file types and URL schemes they open, and which
on-demand packages they need. The built-in catalog is assembled in
`shell/app-table.ts`; `sdk/system/apps.ts` exposes the shared app service.
Wrench-made `.wap` apps and Scribe scripts can extend the desktop at runtime
using the same widgets and services.

### YoreFS

**YoreFS** gives apps a common virtual filesystem:

- `/Home` — your documents, settings, and app data
- `/Apps` — built-in and installed app launchers
- `/Discs` — mounted on-demand content packages and disc images
- `/Neighbors` — folders shared by peers on YoreNet

Host folders and running guest systems (over 9P, SMB, or AFP) can also be
mounted. Storage is local to the selected browser or native profile; sharing
and sync are explicit. Document history and drafts are shared system services
available to editors, including apps made in Wrench.

### Networking (YoreNet)

**YoreNet** connects desktops for presence, chat, mail, file sharing, websites,
and real-time collaboration. It uses WebRTC through vendored Trystero, with
Nostr relays for signaling and STUN/TURN infrastructure when direct connections
are unavailable. New app networking uses the shared Rooms API in
`sdk/net/rooms.ts`.

The static desktop needs no application server, though online features rely on
external infrastructure: Chirp publishes to public Nostr relays, Surf and guest
programs reach the wider web through a configurable uplink on Yore's virtual
TCP/IP network, and large optional packages/engines download on demand. Local
tools and installed content work offline.

## Development

Read [CLAUDE.md](../CLAUDE.md) for the full architecture rules, app model,
platform layering, and contribution workflow (despite the filename, it is the
shared repository guide for all coding agents). [AGENTS.md](../AGENTS.md) adds
environment notes.

Before pushing, run all four CI checks:

```sh
bun run lint
bun run format:check
bun run typecheck
bun run test
```

The ISO-related unit tests require `xorriso`. UI changes also need visual
verification with the repository-pinned `bunx agent-browser`; setup and
guidelines are documented in [CLAUDE.md](../CLAUDE.md).
