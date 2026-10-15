# Noto Color Emoji browser fallback

`Noto-COLRv1.ttf` is the unmodified COLRv1 OpenType face from
[`googlefonts/noto-emoji`](https://github.com/googlefonts/noto-emoji), pinned to
commit `1ffdd21391dd1f25c081fa93a9dea0c7c029442b`. Browser Skia fetches
this local asset only after it sees a missing emoji glyph; it is not loaded at
desktop startup. CanvasKit paints this face with color glyphs.

- Upstream path: `2D/fonts/Noto-COLRv1.ttf`
- Source URL: https://raw.githubusercontent.com/googlefonts/noto-emoji/1ffdd21391dd1f25c081fa93a9dea0c7c029442b/2D/fonts/Noto-COLRv1.ttf
- SHA-256: `b8e25ea68db82f9e4d0aee921f4420be2be39887bd5c893a2ad98710531f9d0c`
- Size: 5,038,236 bytes
- License: SIL Open Font License 1.1, copied unmodified from upstream
  `2D/fonts/LICENSE` to [`licenses/Noto-Emoji-OFL.txt`](licenses/Noto-Emoji-OFL.txt).

To refresh, download both files from a reviewed upstream commit, update the
commit and checksum here, then run `shasum -a 256 fonts/Noto-COLRv1.ttf` to
verify the committed bytes.
