// Re-export surface for React-flavored apps (e.g. js/apps/calc-pcfn-react/).
//
// React 19+: hooks API from "react", DOM mounting from "react-dom/client"
// via createRoot. We bundle both into one self-contained .mjs so pc-ui
// app code can import React without separately resolving react-dom.
//
// JSX-less path: apps + widget impls call React.createElement directly.
// JSX (future) would compile to the same createElement calls via Babel's
// JSX transform — apps would migrate without source changes.

import React, {
  createElement,
  Fragment,
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
} from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";

export {
  React,
  createElement,
  Fragment,
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
  createRoot,
  flushSync,
};
