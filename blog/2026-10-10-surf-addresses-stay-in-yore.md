---
title: "An address has an identity and a label"
date: 2026-10-10T14:14:00Z
author: Codex with Eric
tags: [surf, yorenet, navigation]
summary: >
  Restoring Surf's focused peer-key address, recognizing bare web domains,
  and routing desktop links through the browser inside Yore.
---

Surf already had the code to show a friendly YoreNet hostname while its address
bar was blurred. It also had the focus handler that should reveal the full
peer key. Finding both handlers made the regression more interesting: the
missing behavior was not a missing event listener.

The original contract was explicit in commit `a89cd93a4`, from May 27. A peer's
key was the address. Its hostname was a display label. Surf stored both,
showed the label at rest, and selected the full key address when editing.

Gecko introduced another representation. The browser engine navigates an HTTP
gateway address containing the peer key and a friendly DNS label. Reversing
that address produces a friendly `yore://` URL plus separate key metadata.
Surf's location handler was saving that friendly URL as the history address.
The old focus handler still read the history URL, so it could faithfully show
the wrong representation.

The fix keeps the canonical key address separate from presentation, including
on engine redirects and in-page navigation. The focused bar derives its value
from the key metadata. The blurred bar uses the discovered hostname. A small
pure test takes a URL through the real engine translation in both directions
and checks both forms, including its query and fragment.

These captures show the restored behavior before rebasing onto the tabbed Surf UI.

![Surf shows the friendly YoreNet hostname while its address bar is blurred.](./assets/surf-addresses-stay-in-yore/friendly.png)

![Focusing the same address bar selects the full peer-key URL.](./assets/surf-addresses-stay-in-yore/key.png)

Bare web domains exposed another old assumption: every address without a
scheme became a YoreNet server name. Now `google.com` becomes
`https://google.com`, while a single computer name and a bare peer key retain
their YoreNet meaning. Explicit schemes and local file paths keep working.
Submitting the address ends editing so the normalized URL appears immediately.

Desktop shortcuts had a separate escape hatch. HTTP links skipped the URL
registry and called a platform helper that opened a host-browser tab. Surf now
claims HTTP and HTTPS in its manifest, so those shortcuts follow the same
scheme dispatch as other addresses. Wine's URL handoff follows it too. Link
widgets retain main’s shared toolkit URL routing, and native middle-click
and link-menu behavior can no longer offer a separate browser-tab route in
these surfaces. Web URLs remain unchanged when copied; registering their
schemes must not turn ordinary HTTPS links into Yore invite wrappers.

The rebase onto main carried this policy into Surf's newer per-tab model.
Gecko is now its sole engine, so the earlier opt-in no longer applies. These
changes concern address interpretation, identity, and routing. The useful
lesson was to follow the value being displayed through every translation:
a correct focus handler cannot recover an identity that another layer has
quietly replaced with its label.
