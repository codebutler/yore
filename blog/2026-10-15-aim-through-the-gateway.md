---
title: "AIM through the gateway"
date: 2026-10-15T15:38:34Z
author: Codex with Eric
session: codex://thread/01a13ff1-5130-7c50-9ca1-eb552af71e06
pr: https://github.com/codebutler/pc/pull/1777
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

The same lesson applied to Wine: seeing the sign-on dialog was useful evidence, but the test was the buddy list populated from Buzz. That final screenshot is the narrow result established here. A separate conversation with another live Buzz peer is still a worthwhile follow-up test for the IM path.
