# Appearance

The Appearance control panel sets the system accent color, window effects,
and window placement.

## Theme

- **Color** — system-wide accent. Highlights, window chrome, selection, and
  body text follow the chosen hue. **Blue** is the default (the original
  look). The choice persists in this browser and applies immediately.

## Typography

- **Monospace** — choose Iosevka Term Slab or Monaspace Krypton for terminals,
  code editors, consoles, tables, and code blocks. The choice persists in this
  browser. Changing it restarts the desktop so terminals and other renderers
  measure the new font consistently.

## Window effects

Wobbly windows, Genie minimize, and close effects need html-in-canvas
(Canvas2D `drawElementImage` / nested `layoutsubtree` canvases). When the
browser doesn’t support that, those controls are disabled.

- **Wobbly windows** — jelly mesh while dragging or resizing (off by default).
- **On open** — **Fade** or **Interlace**.
- **On close** — what happens to a window as it closes: **Fade** (the plain
  fade-out, the default), **Burn** (fire dissolve), **Dust** (it crumbles
  to dust that blows away), or **Wipe**.
- **Genie minimize** — warp to/from the taskbar (and sheet dialogs).
- **UI sounds** — short cues for windows, menus, and menu-item hover. They work
  even when the browser cannot draw window textures.

Virtual-desktop switches always play the 3D desktop cube when the browser
supports html-in-canvas — there's no toggle for it.

## Window placement

- **Snap windows to grid** — align edges to the desktop’s 10px cell grid
  while dragging and resizing (default on). Turn off for free placement.

Settings apply system-wide and persist in this browser.
