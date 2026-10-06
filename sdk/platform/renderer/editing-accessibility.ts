import type { EditingInput, EditingPresentation } from "./editing-contract.ts";

/** A host snapshot of the shared editing owner, before any OS serialization.
 * Text services must retain session/field/revision identity for queued actions.
 * Password contents are masked here, before crossing into a host peer. */
export function editingAccessibility(
  view: EditingPresentation,
  options: { readonly label: string; readonly password: boolean; readonly readOnly: boolean },
) {
  const field = view.goToLine ? "line" : (view.search.field?.name ?? "document");
  const state = view.goToLine?.state ?? view.search.field?.state ?? view.state;
  const password = field === "document" && options.password;
  const selection = state.selection;
  const text = password ? "•".repeat(state.text.length) : state.text;
  return Object.freeze({
    session: view.goToLine?.session ?? view.search.field?.session ?? view.session,
    field,
    revision: state.revision,
    label:
      field === "line"
        ? "Go to line"
        : field === "text"
          ? "Find"
          : field === "replacement"
            ? "Replace with"
            : options.label,
    text,
    protected: password,
    readOnly: field === "document" && options.readOnly,
    composing: state.composing !== null,
    selection: Object.freeze({ ...selection }),
    selections: Object.freeze(
      (field === "document" && !state.composing ? view.selections : [selection]).map((range) =>
        Object.freeze({ ...range }),
      ),
    ),
    primarySelection: field === "document" && !state.composing ? view.primarySelection : 0,
    selectedText: text.slice(
      Math.min(selection.anchor, selection.focus),
      Math.max(selection.anchor, selection.focus),
    ),
  });
}

export type EditingAccessibilitySnapshot = ReturnType<typeof editingAccessibility>;
export type EditingAccessibilityAction =
  | { readonly type: "select"; readonly anchor: number; readonly focus: number }
  | {
      readonly type: "select-ranges";
      readonly ranges: readonly { readonly anchor: number; readonly focus: number }[];
      readonly primary: number;
    }
  | { readonly type: "replace-selected-text"; readonly text: string };

/** Admit queued host actions only against the exact current editing owner.
 * The renderer separately rechecks focus/eligibility before calling this.
 * Composition is owned by the input method, never committed by an AX setter. */
export function editingAccessibilityInput(
  expected: EditingAccessibilitySnapshot,
  current: EditingAccessibilitySnapshot,
  action: EditingAccessibilityAction,
): EditingInput | null {
  if (
    expected.session !== current.session ||
    expected.field !== current.field ||
    expected.revision !== current.revision ||
    current.composing
  )
    return null;
  let input: EditingInput;
  if (action.type === "select-ranges") {
    if (
      !action.ranges.length ||
      !Number.isInteger(action.primary) ||
      action.primary < 0 ||
      action.primary >= action.ranges.length ||
      !action.ranges.every((range) =>
        [range.anchor, range.focus].every(
          (offset) => Number.isInteger(offset) && offset >= 0 && offset <= current.text.length,
        ),
      )
    )
      return null;
    input = { type: "select-ranges", ranges: action.ranges, primary: action.primary };
  } else if (action.type === "select") {
    if (
      ![action.anchor, action.focus].every(
        (offset) => Number.isInteger(offset) && offset >= 0 && offset <= current.text.length,
      )
    )
      return null;
    input = { type: "select", anchor: action.anchor, focus: action.focus };
  } else {
    if (current.readOnly) return null;
    input = { type: "text", text: action.text };
  }
  if (current.field === "line") return { type: "line-field", session: current.session, input };
  if (current.field !== "document") return { type: "search-field", field: current.field, input };
  return input;
}
