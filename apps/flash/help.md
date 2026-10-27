# Flash

A Flash Player emulator. It plays `.swf` Flash movies and games — the
format that powered most of the web's animation, games, and interactive
content in the 2000s, before browsers dropped Flash support entirely.

## Browsing the catalog

Flash opens to a searchable catalog of the Internet Archive's curated
**"Software Library: Flash Games"** collection — thousands of preserved
Flash games sorted by popularity. Type in the search box to filter, then
click a game to download and play it. (The games stream from the Internet
Archive through pc's preview proxy, so this needs a network connection;
your own files below work fully offline.)

## Loading your own movie

Double-click a `.swf` file in Filer to launch it, or use **Open from
Movie…** in the toolbar (Ctrl/⌘+O, or the window's title menu). **Open
Recent** lists the movies you opened lately. `.spl` (Shockwave/Director-exported
Flash) files also open here. **Back to Catalog** returns you to the browser.

## Controls

Use the **Rewind**, **Play** and **Pause** toolbar buttons to control playback. Keyboard and
mouse input inside the movie itself work the same as they did in the
original Flash Player — click the window first to give it focus.

## Notes

- Powered by [Ruffle](https://ruffle.rs) (vendored), an open-source Flash
  Player emulator. Not every `.swf` plays perfectly — Ruffle's AVM1/AVM2
  support is very good but not 100% complete.
- You supply your own `.swf` files; none are bundled.
