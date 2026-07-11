# Pager — sdk/gui toolkit port

**Shows:** The multi-window Pager (AIM/ICQ-style IM) ported from the legacy
template.html + style.css + DOM path onto the `sdk/gui` toolkit (all-TypeScript).
Buddy-list singleton + per-peer IM windows + per-channel chat-room windows +
sign-on and the secondary dialogs, all built from toolkit widgets on a reactive
`store.ts`.
**Area:** js/apps/pager/
**Used in:** PR (Pager toolkit port) · branch claude/shadowrealm-app-exploration-3jyheq
**Captured:** 2026-07-11

## Buddy list — before (classic) / after (toolkit)

<table>
<tr><th>Before (origin/main, classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./pager-before.png" alt="classic buddy list"></td>
<td><img src="./pager-after.png" alt="toolkit buddy list"></td>
</tr>
</table>

## The other windows (toolkit)

<table>
<tr><th>Sign On</th><th>IM window</th></tr>
<tr>
<td><img src="./pager-signon.png" alt="sign on window"></td>
<td><img src="./pager-im.png" alt="IM window"></td>
</tr>
<tr><th>Chat room (resizable members pane)</th><th>Preferences</th></tr>
<tr>
<td><img src="./pager-chat.png" alt="chat room window"></td>
<td><img src="./pager-prefs.png" alt="preferences dialog"></td>
</tr>
<tr><th>Join a Chat</th><th></th></tr>
<tr>
<td><img src="./pager-joinchat.png" alt="join a chat dialog"></td>
<td></td>
</tr>
</table>
