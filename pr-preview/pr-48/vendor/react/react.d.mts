// Type-side companion for react.mjs. Bundled .mjs ships // @ts-nocheck,
// so without this sibling .d.ts the exports default to `any`.

import React from "react";
export { React };
export {
  createElement,
  Fragment,
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
} from "react";
export { createRoot } from "react-dom/client";
export { flushSync } from "react-dom";
