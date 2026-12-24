# tcpip.js downstream history

The former DHCP overlay and pc-local JS patch have been removed. DHCP fixes,
dual-stack DNS, generic routing, and the interface APIs now live in Eric's
`codebutler/tcpip.js` fork.

`build-js.sh` pins and builds commit
`209172657b72efc8051e73a68df1c21ce92ccee7`; it applies no pc-local patches and
does not post-process the generated bundle.

See `SOURCE.md` and `build-js.sh` for the reproducible build.
