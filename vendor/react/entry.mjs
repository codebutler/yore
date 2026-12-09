// Re-export surface for sdk/gui/internal/react-host.ts. React's core (elements,
// hooks) and react-reconciler are bundled TOGETHER so the reconciler shares
// the one copy of React's internals the hooks write to. There is no React DOM:
// the host instances are YoreUI widgets. Bundled into vendor/react/react.mjs
// by vendor/build.sh.

export {
  createContext,
  createElement,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  version,
} from "react";
export { default as createReconciler } from "react-reconciler";
export {
  ConcurrentRoot,
  DefaultEventPriority,
  DiscreteEventPriority,
  LegacyRoot,
  NoEventPriority,
} from "react-reconciler/constants";
