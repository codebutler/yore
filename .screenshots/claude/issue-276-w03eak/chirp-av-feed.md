# Chirp — video & audio posts in the feed

**Shows:** The Firehose with two new posts — one carrying a `<video controls>`
attachment (first frame rendered) and one carrying a native `<audio controls>`
clip. Confirms attach → content-hash → broadcast → fetch → render for both
non-image media kinds.
**Area:** js/apps/chirp/ + js/chirp/media.js
**Used in:** PR #328 · commit e3181a4
**Captured:** 2026-06-26

![Chirp Firehose showing a video post and an audio post](./chirp-av-feed.png)
