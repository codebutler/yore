# tcpip.js downstream history

The former DHCP overlay and pc-local JS patch have been removed. DHCP fixes,
dual-stack DNS, generic routing, and the interface APIs now live in Eric's
`codebutler/tcpip.js` fork.

`build-js.sh` pins and builds commit
`db03c2b13a0de4ddf87608f26748bc2bc0250489`; it applies no pc-local patches and
does not post-process the generated bundle.

See `SOURCE.md` and `build-js.sh` for the reproducible build.
