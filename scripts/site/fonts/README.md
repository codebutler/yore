# Site fonts

`slab-regular.woff2` and `slab-bold.woff2` are subsets of Iosevka Term Slab,
cut from `fonts/IosevkaTermSlab-Regular.woff2` and
`fonts/IosevkaTermSlab-Bold.woff2`. Those are 1.8 MB each, too much for a web
page to download; the subsets are about 20 KB. Nothing about the letters is
changed: glyphs outside the ranges below and all ligatures are left out. A
character outside them falls back to the reader's own monospace face.

Iosevka is under the SIL Open Font License 1.1 (`fonts/licenses/Iosevka-OFL.txt`),
which allows subsets and reserves no font name. The build puts the licence next
to the fonts it publishes, and does the same for VT323, which it copies whole
from `fonts/gf-22.woff2`.

The build never makes these files. To cut them again after `fonts/` changes, run
this from the repository root:

```sh
for weight in Regular Bold; do
  uvx --from 'fonttools[woff]' pyftsubset "fonts/IosevkaTermSlab-$weight.woff2" \
    --unicodes="U+0020-007E,U+00A0-00FF,U+2010-2027,U+2030-203A,U+20AC,U+2122,U+2190-2199,U+2212,U+2318,U+2325,U+21E7,U+2303,U+25B6,U+25B8,U+25BE,U+2500-257F,U+2713,U+2717,U+2264,U+2265" \
    --layout-features=kern --flavor=woff2 \
    --output-file="scripts/site/fonts/slab-$(echo "$weight" | tr '[:upper:]' '[:lower:]').woff2"
done
```
