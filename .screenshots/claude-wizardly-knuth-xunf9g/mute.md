# Chirp mute — feed before/after + profile

**Shows:** Muting an author removes them from the Firehose live, but their post still shows on their own Profile (with an Unmute button).
**Area:** js/chirp/lists.js + js/apps/chirp/
**Used in:** PR #276 follow-up · commit pending
**Captured:** 2026-06-25

<table>
  <tr><th>Firehose before mute</th><th>Firehose after muting Alice</th></tr>
  <tr>
    <td><img src="./mute-before.png" alt="Firehose showing posts from both authors"></td>
    <td><img src="./mute-after.png" alt="Firehose showing only the un-muted author"></td>
  </tr>
</table>

Muted author's own profile still surfaces their posts:

![Muted author profile with Unmute button](./mute-profile.png)
