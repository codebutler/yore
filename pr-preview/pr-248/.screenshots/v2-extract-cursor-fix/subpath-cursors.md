# Cursor absolute-URL fix under a deploy subpath

**Shows:** pc desktop + Calc window served from `/pc/pr-preview/pr-999/` (a simulated PR-preview subpath). With the fix, the `--cursor-*` custom properties resolve to absolute `url("<base>img/…")` values that include the `pr-999` segment, so shadow-root consumers no longer 404 to native-keyword cursors (issue #29).
**Area:** index.html (cursor bootstrap), css/cursors.css consumers
**Used in:** PR (#169) · branch v2-extract-cursor-fix
**Captured:** 2026-06-20

Programmatic verification (headless Chromium under the subpath) confirmed every
checked cursor var resolves to a `200` absolute URL containing `/pc/pr-preview/pr-999/img/`,
with zero failed `svg-cursor` requests; the pre-fix relative path
(`/pc/pr-preview/img/…`, pr-999 dropped) returns `404`. Root deploy (`/`) is
unaffected — the var resolves to `http://localhost/img/…`, also `200`.

![pc desktop with Calc open, served from a PR-preview subpath, cursors resolving correctly](./subpath-cursors.png)
