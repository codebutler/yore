# Mail (toolkit)

**Shows:** The Mail client ported to sdk/gui. The **mailbox** (before/after
below) is a resizable `SplitView` of the folder rail (a `Sidebar` with reactive
unread/queued count badges — Inbox shows "1") against a vertical `SplitView` of
the message list (`DataTable` — From/Subject/Received, the seeded "Welcome to PC
Mail") over the preview pane, with the action toolbar (Compose/Reply/Forward/
Delete) on top and the local Mail address in the statusbar. The **compose**
window (second image) is a per-session window: the recipient picker, Subject
input, body textarea, and Discard/Send. All chrome is toolkit widgets — no new
widget was needed (`Sidebar` already covers the folder rail; the roadmap's
`NavGroup` proved unnecessary). Only the preview body's custom-kind renderer
(calendar invites) and the two rich dialogs live in the `mail-window.ts` driver.
The `js/mail/` transport/store/identity services stay `.js` (Calendar consumes
them). Pixel-faithful to the classic app.
**Area:** js/apps/mail/ (view.ts + compose-view.ts + mail-window.ts + index.ts + mail-model.ts)
**Used in:** PR (mail port) · #420 · #60
**Captured:** 2026-07-10

## Mailbox — before (classic) vs after (toolkit)

<table><tr>
<td><b>Before (classic)</b><br><img src="./mail-before.png" width="380"></td>
<td><b>After (toolkit)</b><br><img src="./mail-after.png" width="380"></td>
</tr></table>

## Compose window (toolkit)

![Mail compose window on the toolkit](./mail-compose.png)
