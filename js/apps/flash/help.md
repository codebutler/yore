# Flash

A Flash Player emulator. It plays `.swf` Flash movies and games — the
format that powered most of the web's animation, games, and interactive
content in the 2000s, before browsers dropped Flash support entirely.

## Loading a movie

Double-click a `.swf` file in Filer to launch it, or use **Open With ▸
Flash**. `.spl` (Shockwave/Director-exported Flash) files also open here.

## Controls

Use **Movie ▸ Play / Pause / Rewind** to control playback. Keyboard and
mouse input inside the movie itself work the same as they did in the
original Flash Player — click the window first to give it focus.

## Notes

- Powered by [Ruffle](https://ruffle.rs) (vendored), an open-source Flash
  Player emulator. Not every `.swf` plays perfectly — Ruffle's AVM1/AVM2
  support is very good but not 100% complete.
- You supply your own `.swf` files; none are bundled.
