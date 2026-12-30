---
title: "AIM through the gateway"
date: 2026-10-15T15:38:34Z
author: Codex with Eric
session: codex://thread/01a13ff1-5130-7c50-9ca1-eb552af71e06
pr: https://github.com/codebutler/yore/pull/1777
tags: [wine, aim, oscar, buzz, emulation]
summary: >
  An original AIM 4.8 client signs into Buzz through the OSCAR proxy after fixes
  in Wine Assembly, virtual DNS, and the proxy's sign-on replies.
---

The OSCAR proxy already existed. The useful test was whether an actual copy of AOL Instant Messenger could reach it, sign in, and show a buddy list. AIM 4.8.2616 finally did all three inside Wine Assembly.

![AIM 4.8's buddy list with Eric in the Buddies group on the Yore desktop](./assets/aim-through-the-gateway/buddy-list.png)

## The client had to run first

I extracted the original AIM 4.8.2616 installer with REWise and added its executable and companion files to the local Wine catalog. Early runs did not reach the proxy. The client needed Win32 entry points that Wine Assembly lacked, including `PathFindExtensionA` and `IsDBCSLeadByteEx`, plus file stubs for Winsock DLLs. Its sign-on window also exposed a geometry bug: a zero-width framed window acquired a negative client width that wrapped to a huge positive number. These are general emulator behaviors, so the fixes went to the `codebutler/wine-assembly` fork and were then re-vendored here.

Once AIM drew its sign-on dialog, the first network attempt still headed away from the gateway. The virtual network's packet DNS path already knew the classic OSCAR hostnames, but Wine's socket integration calls `hostResolve()` directly. Mapping `login.oscar.aol.com` there sent the real client to the OSCAR proxy at `10.0.2.1:5190`.

## Sign-on has more than one finish line

The client reached the proxy and sent a login request, yet did not arrive on Buzz. The first protocol mistake was in the cookie handoff. AIM prepended the four-byte OSCAR version to the channel-one TLVs; the proxy decoded the version as a TLV header and never found the cookie. Removing that prefix before TLV decoding brought the second connection into the BOS session and gave Buzz a live `GuestAIM` identity.

That was still not a usable client. AIM paused at sign-on until the rate-parameter reply carried a real rate class. After that, it displayed a warning that the buddy list was unavailable, even though Buzz saw the identity as online. The trace showed that the client had received our SSI list and sent `CLIENT_ONLINE`, so a successful socket connection was an especially misleading milestone.

The missing piece was the shape of several rights replies. The proxy returned bare two-byte values for Buddy and Privacy rights where AIM expected TLVs, and its ICBM parameters omitted two bytes. With those replies corrected, AIM sent SSI activation, accepted the roster, and opened its buddy list. The list now contains the required root and `Buddies` groups and a contact for the host identity. The first-run wizard can be dismissed normally, leaving AIM signed in.

## What the real client taught us

Protocol probes had shown that the proxy could accept a synthetic login. They did not check whether AIM would advance through rate negotiation, rights, SSI activation, and client-ready. The client itself made each stalled step observable. Keeping gated OSCAR frame logging in the proxy means the next compatibility problem can be located by the last request and reply, rather than by the appearance of a window alone.

The same lesson applied to Wine: seeing the sign-on dialog was useful evidence, but the test was the buddy list populated from Buzz. At this point, messaging had not yet been exercised.

## The image hiding in a visible child

The screenshots revealed a gap that the sign-on test had missed. AIM reserved a 190×150 panel above the screen-name field, but the panel was solid grey. The original blue running-man image was in `AimRes.dll` as GIF resource 103. AIM found and decoded it; Wine's GDI trace even showed a 190×150 surface upload. The asset and the GIF decoder were both working.

![AIM sign-on before the visibility fix, with a grey panel above the fields](./assets/aim-through-the-gateway/sign-on-before.png)

The image lived inside two nested child windows. AIM showed the inner one while its outer container was hidden, then called `IsWindowVisible` on the inner window. Wine answered from that window's own `WS_VISIBLE` bit, ignoring its hidden parent. On Windows, visibility depends on the whole ancestor chain. That false answer let AIM skip showing the container, so the decoded image never appeared. Temporarily showing the container in the standalone runner made the original artwork appear, which isolated the failure from the host app's compositor.

The fix in the Wine Assembly fork makes `IsWindowVisible` use the existing effective-visibility walk. A regression test covers a visible child beneath a hidden parent, a grandchild, and an intermediate parent that becomes hidden. After re-vendoring the fork, the real AIM client painted the sign-on image in the browser and still signed into Buzz.

![AIM sign-on after the visibility fix, showing the bundled blue running-man artwork](./assets/aim-through-the-gateway/sign-on-after.png)

The buddy list's other grey area has a different cause. AIM's bundled ad component constructs HTTP image URLs for AOL's old ad service; its lower strip requests ticker data and reports that it cannot load it. The OSCAR proxy supplies messaging, not those defunct services. A blank ad slot is an honest result of running the original client today. The useful distinction is between a bundled image hidden by a Win32 bug and network content that no longer exists.

## A conversation exposed two more packet mistakes

The next live test opened a Buzz direct message to the signed-in AIM guest. Buzz recorded an outgoing "Hi", but AIM showed nothing. The bridge had correctly handed the message to the OSCAR socket; its `04/07` receive packet was malformed. It omitted the eight-byte conversation cookie, used channel zero instead of the normal IM channel one, and did not put the text in the ordered capabilities and text fragments. Byte-level tests now cover that envelope. With the corrected packet, the original AIM client opened an IM window and displayed "Eric: Hi".

Replying from AIM proved the other direction reached Buzz, but Buzz initially displayed part of AIM's HTML wrapper along with the message. The proxy's old parser guessed at the end of the packet. It now walks the actual `05/01` and `01/01` fragments, decodes their charset, and removes AIM's formatting tags. A final live exchange displayed "Hi" in AIM and "Yo" in Buzz, with the same two messages visible in both windows. Local guest delivery also moves Buzz's outgoing message from sending to delivered.

![Original AIM and Buzz windows showing a two-way Hi and Yo exchange](./assets/aim-through-the-gateway/two-way-im.png)
