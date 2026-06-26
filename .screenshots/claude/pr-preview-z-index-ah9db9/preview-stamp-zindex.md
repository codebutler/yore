# PR-preview stamp z-index fix

**Shows:** The "PR Preview / Evaluation copy" desktop stamp relative to an open window (Calc, positioned over the bottom-left corner where the stamp sits).
**Area:** js/preview-stamp.js
**Used in:** PR (pending) · branch claude/pr-preview-z-index-ah9db9
**Captured:** 2026-06-26

Before, the stamp was appended last to `#cb-screen` and — sharing the window
layer's `--z-desktop` z-index — won the DOM-order tie, painting its text over
the window body. After, it's inserted before `#content`, so windows paint
above it (same trick that keeps windows above desktop icons).

<table>
  <tr><th>Before (stamp over window)</th><th>After (stamp behind window)</th></tr>
  <tr>
    <td><img alt="stamp drawn over the Calc window" src="./preview-stamp-zindex-before.png"></td>
    <td><img alt="stamp hidden behind the Calc window" src="./preview-stamp-zindex-after.png"></td>
  </tr>
</table>
