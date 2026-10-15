# Noto Sans CJK browser fallback

`NotoSansCJKjp-Regular.otf` is the unmodified Japanese OpenType face from
[`notofonts/noto-cjk`](https://github.com/notofonts/noto-cjk), pinned to commit
`f8d157532fbfaeda587e826d4cd5b21a49186f7c`. It covers Han, Hiragana,
Katakana, and Hangul. Browser Skia fetches this local asset on first CJK missing
glyph; it is not loaded during desktop startup. Native Skia uses system font
fallback instead.

- Upstream path: `Sans/OTF/Japanese/NotoSansCJKjp-Regular.otf`
- Source URL: https://raw.githubusercontent.com/notofonts/noto-cjk/f8d157532fbfaeda587e826d4cd5b21a49186f7c/Sans/OTF/Japanese/NotoSansCJKjp-Regular.otf
- SHA-256: `68a3fc98800b2a27b371f2fb79991daf3633bd89309d4ffaa6946fd587f375b5`
- Size: 16,467,736 bytes
- License: SIL Open Font License 1.1, copied unmodified from upstream `Sans/LICENSE`
  to [`licenses/NotoSansCJK-OFL.txt`](licenses/NotoSansCJK-OFL.txt).

To refresh, download the upstream path at a reviewed commit, copy its
`Sans/LICENSE`, update the pinned commit and SHA-256 above, then run
`shasum -a 256 fonts/NotoSansCJKjp-Regular.otf` to verify the committed bytes.
