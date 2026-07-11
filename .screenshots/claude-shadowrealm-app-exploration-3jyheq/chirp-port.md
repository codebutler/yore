# Chirp — sdk/gui toolkit port (before/after)

**Shows:** The Chirp microblog window before (classic template.html/style.css) and after (sdk/gui TypeScript toolkit). Firehose tab with composer + a posted chirp card (avatar identicon, name/handle/time, linkified `#chirp` / `@nobody`, reply/repost/like action row).
**Area:** js/apps/chirp/
**Used in:** PR #TBD · commit TBD
**Captured:** 2026-07-11

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./chirp-before.png" width="360" alt="Classic Chirp Firehose"></td>
<td><img src="./chirp-after.png" width="360" alt="Toolkit Chirp Firehose"></td>
</tr>
</table>

The two are visually equivalent — the only difference is the per-session random identicon avatar. Tab strip, composer (textarea + attach + char count + Chirp button), post card layout, action row, and statusbar all match.

## Additional views

**Profile tab** (own profile header + feed):

![Chirp profile tab](./chirp-profile.png)

**Thread drill-down** (Back + parent post with liked heart + reply composer; tab highlight stays on Firehose):

![Chirp thread view](./chirp-thread.png)

**Composer / feed:**

![Chirp composer](./chirp-composer.png)
