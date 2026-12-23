# Appearance

The Appearance control panel has three tabs: **Theme** (light/dark mode, accent
color and fonts), **Desktop** (the desktop picture) and **Windows** (window effects and
window placement). Where Yore runs the computer itself there is a fourth,
**Monitors**.

## Theme

- **Mode** — **Automatic** follows your system's light/dark setting (the default).
  Choose **Light** or **Dark** to keep that mode regardless of the system setting.
  The choice applies immediately and persists in this browser.
- **Color** — system-wide accent. Highlights, window chrome, selection, and
  body text follow the chosen hue. **Blue** is the default (the original
  look). Choose the striped **Lagoon** swatch for full-color pixel icons on
  the desktop, in Filer, and on the Start menu. Lagoon works in light and dark
  modes. The choice persists in this browser and applies immediately.

## Typography

- **Text cursor** — choose **Block** (the default), **Bar**, or **Underline**
  for text fields and editors. The choice applies immediately and is remembered.
  Native browser controls use the selected shape where the browser supports it.
- **Terminal** — open the font picker to choose a face and size for terminals
  and general monospace text. Spleen at 16 px is the default.
- **Code editor** — choose a separate face and size for code editors and code
  consoles. Departure Mono at 13 px is the default.

Both pickers offer Spleen, Departure Mono, Iosevka Term Slab, and Monaspace
Krypton. Changes apply to open windows and persist in this browser.

## Desktop picture

- **Picture** — **None** shows the desktop's blueprint grid (the default).
  The list also has the pictures that ship with the system, in
  `/System/Pictures`: NASA photographs from Columbia's first launch to
  Sojourner on Mars. A picture you chose yourself is listed too.
- **Other…** (at the end of the list) — pick any picture file (PNG, JPEG,
  WebP, GIF…) from your files. A picture in your Home folder follows the file
  when it's renamed or moved; if the file is deleted, the desktop goes back
  to its blueprint.
- **Different in dark mode** — show another picture while the
  desktop is in dark mode. Pick it from the **Dark** list.
- **Fit** — **Fill screen** crops the picture to cover the desktop, **Fit to
  screen** shows all of it, and **Stretch** distorts it to the desktop's shape.

Desktop toys (right-click the desktop ▸ Toys) draw over the picture. While a
picture is set, icon names sit on a strip of the desktop colour so they stay
readable.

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

## Monitors

Shown only where Yore runs the computer itself (Yore on Linux).

With more than one monitor connected:

- The picture at the top shows where the monitors stand. Drag one to where it is
  on your desk, or press an arrow key on it: the pointer crosses where they
  touch.
- **Monitor** — which one the settings below are for.
- **Use this monitor** — turns it off or on. The last one stays on.
- **Taskbar and desktop icons on this monitor** — makes it the main one.

For each monitor:

- **Resolution** and **Refresh rate** — what the monitor offers.
- **Scale** — a larger one makes everything bigger. Ctrl+Alt with + or -
  changes it for the monitor under the pointer, from anywhere.
- **Rotation** — for a monitor that stands on its side. A panel that is built in
  that way is turned by itself.

A change made here asks to be kept. If you do not answer within 15 seconds
(because you cannot see the question, say) it goes back to what it was, also if
the computer is turned off meanwhile. Each monitor's settings are remembered for
the next time it is connected.
