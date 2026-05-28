// Re-export surface for Preact-flavored apps (e.g. js/apps/clock-preact/).
//
// `h` is Preact's hyperscript factory; `render(vnode, container)` mounts a
// vnode tree as children of a real DOM node. The hooks API (useState,
// useEffect, useRef, useMemo, useCallback) mirrors React's; standard
// function-component model.
//
// `htm` is a tagged-template wrapper around `h` — `html\`<div>${x}</div>\``
// expands to `h('div', null, x)`. Together they give a JSX-less, no-build
// path to React-shaped components.
//
// Bundled into vendor/preact/preact.mjs by vendor/build.sh.

import { h, render, Fragment } from "preact";
import { useState, useEffect, useRef, useMemo, useCallback } from "preact/hooks";
import { signal, computed, effect } from "@preact/signals-core";
import { useSignal, useSignalEffect, useComputed } from "@preact/signals";
import htm from "htm";

export {
  h,
  render,
  Fragment,
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
  signal,
  computed,
  effect,
  useSignal,
  useSignalEffect,
  useComputed,
  htm,
};
