// Declared synchronous verdict policies for RichTextEditor (#2703 § 5.1 / § 5.3).
//
// RichTextEditor's synchronous browser-event hooks (custom link URL policy,
// paste verdict, link-click interception, and embed-delete key handling) must
// answer inside the browser event task. Declaring them as serializable values
// lets main's ShadowTree evaluate verdicts synchronously without blocking on
// the app worker, while main-thread RichTextEditor instances evaluate the exact
// same pure functions directly.

import type { RichTextPasteSample, RichTextPasteVerdict } from "../../platform/renderer/types.ts";
import type { WidgetNode, WidgetRoot } from "../widget-kernel.ts";

const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;

/** Declared paste policy evaluated synchronously during keyboard paste. */
export interface RichTextPastePolicy {
  /** How non-Shift paste handles clipboard content:
   *  - `"default"`: let the editor apply its built-in default
   *  - `"html"`: insert `sample.html` when present
   *  - `"plain"`: always insert `sample.text` as plain text */
  readonly mode: "default" | "html" | "plain";
  /** When Shift is held, insert `sample.text` as plain text. */
  readonly plainTextOnShift?: boolean;
  /** When plain text (without HTML or Shift) is a portable link wrapper
   *  (`…#link=<encoded>`), unwrap it to the inner URL if its scheme is in
   *  this lowercase list. */
  readonly unwrapLinkSchemes?: readonly string[];
  /** When true, return `"default"` while the editor is read-only. */
  readonly requireEditable?: boolean;
}

/** One declared synchronous key verdict rule for a RichTextEditor. */
export interface RichTextKeyPolicyRule {
  /** Key name (`KeyboardEvent.key`, e.g. `"Backspace"`, `"Delete"`). */
  readonly key: string;
  /** Condition evaluated synchronously against the editor's live state. */
  readonly when?: "always" | "embed-selected";
  /** Synchronous verdict returned before the key event is relayed. */
  readonly response: "consume" | "prevent-default";
}

/** Complete serializable policy bundle for one RichTextEditor widget. */
export interface RichTextDeclaredPolicy {
  /** Lowercase custom URL schemes allowed by HTML sanitization / link admission. */
  readonly allowedLinkSchemes?: readonly string[];
  /** Lowercase URL schemes whose clicks the program handles itself. */
  readonly handledLinkSchemes?: readonly string[];
  /** Declared paste verdict policy. */
  readonly paste?: RichTextPastePolicy;
  /** Declared keydown verdict rules. */
  readonly keys?: readonly RichTextKeyPolicyRule[];
}

export function normalizeSchemes(schemes: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const scheme of schemes) {
    const clean = scheme.trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function parseRichTextScheme(raw: string): string | null {
  const match = SCHEME_RE.exec(raw);
  const part = match?.[1];
  return part ? part.toLowerCase() : null;
}

/** True when `href` starts with one of the declared lowercase schemes. */
export function evaluateRichTextSchemes(schemes: readonly string[], href: string): boolean {
  if (!schemes.length) return false;
  const scheme = parseRichTextScheme(href);
  return scheme !== null && schemes.includes(scheme);
}

/** Unwrap a portable link (`…#link=<encoded>`) if its inner URL matches an
 *  allowed scheme; otherwise null. */
export function unwrapPortableLinkForSchemes(
  raw: string,
  schemes: readonly string[],
): string | null {
  if (!schemes.length) return null;
  const hash = raw.indexOf("#link=");
  if (hash === -1) return null;
  let inner: string;
  try {
    inner = decodeURIComponent(raw.slice(hash + "#link=".length));
  } catch {
    return null;
  }
  return evaluateRichTextSchemes(schemes, inner) ? inner : null;
}

/** Evaluate a declared paste policy synchronously for a paste sample. */
export function evaluateRichTextPastePolicy(
  policy: RichTextPastePolicy,
  sample: RichTextPasteSample,
  editable: boolean,
): RichTextPasteVerdict {
  if (policy.requireEditable && !editable) return "default";
  if (policy.mode === "plain") return { insertText: sample.text };
  if (policy.plainTextOnShift && sample.shift) return { insertText: sample.text };
  if (!sample.html && !sample.shift && policy.unwrapLinkSchemes?.length) {
    const internal = unwrapPortableLinkForSchemes(sample.text.trim(), policy.unwrapLinkSchemes);
    if (internal) return { insertText: internal };
  }
  if (policy.mode === "html" && sample.html) return { insertHtml: sample.html };
  return "default";
}

type PolicyObserver = (node: WidgetNode, policy: RichTextDeclaredPolicy) => void;

const nodePolicies = new WeakMap<WidgetNode, RichTextDeclaredPolicy>();
const rootObservers = new WeakMap<WidgetRoot, PolicyObserver>();

export function getRichTextDeclaredPolicy(node: WidgetNode): RichTextDeclaredPolicy | undefined {
  return nodePolicies.get(node);
}

export function setRichTextDeclaredPolicy(node: WidgetNode, policy: RichTextDeclaredPolicy): void {
  nodePolicies.set(node, policy);
  const root = node._root;
  if (root) rootObservers.get(root)?.(node, policy);
}

export function registerRichTextPolicyObserver(
  root: WidgetRoot,
  observer: PolicyObserver,
): () => void {
  rootObservers.set(root, observer);
  return () => {
    if (rootObservers.get(root) === observer) rootObservers.delete(root);
  };
}
