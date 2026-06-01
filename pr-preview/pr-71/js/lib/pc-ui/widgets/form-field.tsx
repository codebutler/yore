// FormField widget — the label + control + helper/error wrapper (Phase-2 plan
// Task 10). A vertical stack: the field Label above the caller's control
// (children), with a helper/error message Label below. Used by the rename /
// new-folder dialogs (a labelled text input with an optional hint or validation
// message underneath).
//
//   FormField({ label: "Name", helper: "Letters and numbers only." },
//     Input({ value: name, onInput }),
//   )
//   FormField({ label: "Name", error: "That name is taken." },
//     Input({ value: name, onInput }),
//   )
//
// There is NO dedicated v1 cb-form-field component — the look is v1's general
// form aesthetics from css/base.css (a plain label above a form control, with a
// dim helper line below). The widget adds NO affordance v1 lacks: no hover wash,
// no cursor, no outline, no transition. EMOTION-ONLY, token-only colors.
//
// EMOTION-ONLY, data-* HOOKS (v2 CSS model — no .cb-*/tag classes):
//   - root    → [data-form-field] + formFieldRecipe (default/error state axis).
//   - label   → the Label widget carrying [data-form-label]; the recipe's
//     descendant rule resolves it to v1's exact label box (14px / `normal`
//     line-height / rgb(var(--c-fg) / 0.9)), overriding the Label md line-height.
//   - message → the Label widget carrying [data-form-message]; helper renders as
//     the "muted" variant, error as the "error" variant (which routes through
//     --c-warn, the project's attention token — there is NO separate error
//     token). `error`, when present, REPLACES `helper` and flips the recipe to
//     its error state (root also gets [data-error] as a query hook).
//
// `error` REPLACES `helper`; with neither, no message element is emitted.
// Pure data builder, no DOM (lives under js/lib/pc-ui/).
//
// Authored in JSX (spec line 187): the `<Box>`/`<Label>` tags call the SAME
// widget functions a direct `Box({...})` / `Label({...})` call used, so the
// emitted inert spec is identical. `data-form-field`/`data-error` (root),
// `data-form-label` (label) and `data-form-message` (message) are stamped AFTER
// build — Box's/Label's builders only carry their own attr allowlist, so the
// data-* query hooks (the recipe's descendant selectors + the dialogs/tests key
// off them) are added here, exactly as before the JSX conversion.
import { Box } from "../primitives.ts";
import { Label } from "./label.tsx";
import { formFieldRecipe } from "../recipes/form-field.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

// ── Marker attributes — the recipe's descendant selector keys off the message
// marker, so it must stay in sync with recipes/form-field.ts. ────────────────
const ROOT_ATTR = "data-form-field";
const LABEL_ATTR = "data-form-label";
const MESSAGE_ATTR = "data-form-message";

export interface FormFieldProps {
  // The field label, rendered above the control.
  label: string;
  // Helper text below the control (REPLACED by `error` when that is present).
  helper?: string;
  // Error text below the control — REPLACES `helper` and adds the warn-token
  // error styling (the recipe's error state).
  error?: string;
  style?: StyleObject;
  // The control (an Input / NativeSelect / etc. the caller passes).
  children?: WidgetTree;
}

export function FormField(props: FormFieldProps): ElementSpec {
  const hasError = props.error != null && props.error !== "";
  // error REPLACES helper.
  const messageText = hasError ? props.error : props.helper;
  const hasMessage = messageText != null && messageText !== "";

  const style: StyleObject = {
    ...formFieldRecipe({ variant: hasError ? "error" : "default" }),
    ...props.style,
  };

  // The field label — the default Label variant (inherited fg, no v1 transform),
  // carrying the [data-form-label] hook the recipe's descendant rule targets so
  // it resolves to v1's exact label box (14px / `normal` line-height /
  // rgb(var(--c-fg) / 0.9)), overriding the Label md size's 1.4 line-height.
  const labelEl = (<Label>{props.label}</Label>) as ElementSpec;
  labelEl.attrs = { ...labelEl.attrs, [LABEL_ATTR]: "" };

  // The helper/error message — the Label widget too, helper as "muted", error
  // as "error" (→ --c-warn). It also carries the [data-form-message] hook the
  // recipe's descendant rule targets (stamped after build, since Label's spec
  // builder doesn't carry that attr).
  let messageEl: ElementSpec | undefined;
  if (hasMessage) {
    messageEl = (
      <Label variant={hasError ? "error" : "muted"} size="sm">
        {messageText}
      </Label>
    ) as ElementSpec;
    messageEl.attrs = { ...messageEl.attrs, [MESSAGE_ATTR]: "" };
  }

  // Vertical stack: the field label (default Label variant — inherited fg, no v1
  // transform), then the caller's control (props.children) verbatim as the middle
  // child, then the message (when present) trailing. JSX collects these into the
  // same flat children array a direct `Box({ children: [...] })` built.
  const spec = (
    <Box style={style}>
      {labelEl}
      {props.children}
      {hasMessage && messageEl}
    </Box>
  ) as ElementSpec;

  // [data-form-field] is the query hook (dialogs / tests find the field); the
  // recipe also reaches through it. Box's builder only carries BOX_ATTRS, so
  // stamp it (+ [data-error] as a state query hook) here.
  const attrs: Record<string, unknown> = { ...spec.attrs, [ROOT_ATTR]: "" };
  if (hasError) attrs["data-error"] = "";
  spec.attrs = attrs;
  return spec;
}
