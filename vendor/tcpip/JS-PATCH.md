# tcpip.js downstream history

The former DHCP overlay and pc-local JS patch have been removed. DHCP fixes,
dual-stack DNS, generic routing, and the interface APIs now live in Eric's
`codebutler/tcpip.js` fork.

`build-js.sh` pins and builds commit
`76197c93b3251905b2fa37e8b2efea9209f43508`; it applies no pc-local patches and
does not post-process the generated bundle.

See `SOURCE.md` and `build-js.sh` for the reproducible build.
