# Beacon sidebar discover item — online dot (Dot retrofit)

**Shows:** The "online now" indicator dot used in the sidebar's Discover
section, before (hand-rolled `Span` + inlineFlex) and after (toolkit `Dot`
widget). Rendered via a synthetic same-context harness (a real discoverable
online peer needs live P2P signaling unavailable in this sandbox) that
constructs the exact widget chain each revision's source used. Byte-identical
at pixelmatch threshold 0 (0/2400 px changed); computed style identical
except `flex-shrink` (1 → 0, from `Dot`'s baked-in `.flexNone()` — inert here
since the dot has an explicit fixed width and isn't inside a squeezing flex
container). Screenshots are 4x nearest-neighbor scaled from a 60×40 crop.
**Area:** js/apps/beacon/view.ts (`mkDiscoverItem`)
**Used in:** wf-beacon-retrofit branch retrofit (Wave 2 toolkit-primitive adoption)
**Captured:** 2026-07-09

<table>
<tr><td>Before (Span)</td><td>After (Dot)</td></tr>
<tr>
<td><img src="./discover-dot-before.png" alt="discover online dot before retrofit"></td>
<td><img src="./discover-dot-after.png" alt="discover online dot after retrofit"></td>
</tr>
</table>
