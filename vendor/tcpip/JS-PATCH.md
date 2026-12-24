# tcpip.js downstream history

The former DHCP overlay and pc-local JS patch have been removed. DHCP fixes,
dual-stack DNS, generic routing, and the interface APIs now live in Eric's
`codebutler/tcpip.js` fork.

`build-js.sh` pins and builds commit
`36c026ccbf17c052abd508f6d9e5efa9c113f329`; it applies no pc-local patches and
does not post-process the generated bundle.

See `SOURCE.md` and `build-js.sh` for the reproducible build.
