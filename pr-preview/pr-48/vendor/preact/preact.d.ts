// Type-side companion for preact.mjs. Bundled .mjs ships // @ts-nocheck,
// so without this sibling .d.ts the exports default to `any`. tsc auto-
// discovers <name>.d.ts next to <name>.mjs, so re-exporting from the
// upstream packages restores h-style + hooks typings.

export { h, render, Fragment } from "preact";
export { useState, useEffect, useRef, useMemo, useCallback } from "preact/hooks";
export { default as htm } from "htm";
