# tcpip.js downstream history

The former DHCP overlay and pc-local JS patch have been removed. DHCP fixes,
dual-stack DNS, generic routing, and the interface APIs now live in Eric's
`codebutler/tcpip.js` fork.

`build-js.sh` pins and builds commit
`d14d6ea08dd94c4c225dbcea036aa5f5b705515a`; it applies no pc-local patches and
does not post-process the generated bundle.

See `SOURCE.md` and `build-js.sh` for the reproducible build.
