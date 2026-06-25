# Omnia full-text search — Titles vs Full text

**Shows:** The Encyclopedia search with the new Titles ↔ Full text scope toggle. Left: title-only search for "Stagira" finds just the *Stagira* article. Right: Full text mode surfaces *Aristotle* too (Stagira appears only in its body), ranked below the title hit.
**Area:** js/apps/omnia/ (+ js/omnia/fts.js, scripts/omnia/build-fts-index.mjs)
**Used in:** issue #287 · branch claude/beautiful-franklin-hgm1ud
**Captured:** 2026-06-25

<table>
<tr><th>Titles mode</th><th>Full text mode</th></tr>
<tr>
<td><img src="./omnia-titles.png" alt="Title search for Stagira → only the Stagira article"></td>
<td><img src="./omnia-fulltext.png" alt="Full-text search for Stagira → Stagira and Aristotle"></td>
</tr>
</table>

Opening the body-only hit reads normally:

![Aristotle article opened from a full-text body match](./omnia-fts-article.png)

> Verified end-to-end against a synthetic Omnia disc built locally (the real
> corpus ships on R2; rebuild + re-upload the disc and bump the registry
> version to ship the index — see .claude/rules/disc-packages.md).
