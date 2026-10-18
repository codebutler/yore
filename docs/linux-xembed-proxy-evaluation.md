# XEmbed to SNI proxy evaluation

This is the gate 0 decision record for the Linux guest tray work. The choice is
still open. Keep the XEmbed fallback in the draft branches until a candidate
has been cross-built and exercised in the wasm guest; source inspection alone
does not prove a proxy cannot run.

| Candidate | Pinned source | Source inspection | Guest result |
| --- | --- | --- | --- |
| [KDE xembed-sni-proxy](https://github.com/KDE/plasma-workspace/tree/master/xembed-sni-proxy) | `7ae68932fdfb4ad50fbb633ef1f3751f3f404d91` | CMake links Qt Core/DBus, six KF6 libraries, nine XCB components, and Xtest. Source files carry LGPL and GPL identifiers. The current guest image has X11/XCB dependencies for XChat but no Qt6/KF6 closure. | Cross-build and runtime test pending. No conclusion about viability. |
| [xembsni](https://github.com/jmylchreest/xembsni) | `7de94a2afdc8bed78afd448b4dbe49076de3b98a` | Rust workspace declares edition 2024, Rust 1.85, Tokio multithread runtime, x11rb, and zbus. Workspace license is MIT OR Apache-2.0. The current guest derivations use the C/C++ wasm32 Linux toolchain and do not provision a Rust target toolchain. | Cross-build and runtime test pending. No conclusion about viability. |
| Current generic XEmbed manager | codebutler/nix-wasm draft PR #250 | Small C/Xlib/Xrender service. Native C compile succeeds. It currently uses a separate vsock connection and legacy XID frames, so it still needs consolidation with the guest desktop service if selected. | Guest image build and XChat icon/click proof pending. Fallback only. |

## Tests needed to make the choice

For each upstream candidate, use the pinned source and the same wasm32 Linux
toolchain as the image. Record the build log, resulting closure size, startup on
`:1`, SNI registration with the guest watcher, XChat icon update, primary and
context click, menu placement, and exit/restart cleanup. If a candidate fails,
record the specific missing dependency or runtime behavior. Only then decide
whether to ship the generic fallback. If the fallback is selected, route its
items through the common guest desktop protocol and remove the legacy XID
frames from the host listener.

This checkout is macOS and has no `nix` executable or wasm guest cross
toolchain. The native C checks and host tests do not substitute for the guest
image proof. The draft PRs stay draft until the release gates in
[linux-guest-tray-attention-plan.md](linux-guest-tray-attention-plan.md) pass.
