// PathBar — Back/Forward/Up nav buttons + a breadcrumb frame that toggles to a
// free-text path input (spec §Widget catalog; Phase-2 plan). HOST REALM
// (pc-ui-dom): it validates a typed path against the VFS (vfs.stat) and holds a
// little local edit-mode signal, but returns an INERT spec. Faithful port of
// v1's js/path-bar.js + css/cb-path-bar.css.
//
//   PathBar({
//     path: () => current(),            // string | () => string (reactive)
//     onNavigate: (p) => goTo(p),       // crumb click or committed typed path
//     goBack, goForward, goUp,          // () => void  — host owns history
//     canGoBack, canGoForward, canGoUp, // () => bool  — drive disabled state
//   })
//
// The bar owns NO history and NO view toggle — both are the host's job. It
// renders the current path (crumbs or an editable field) and reports navigation
// intent. Crumbs + nav-disabled re-render reactively when `path` changes (the
// host updates history first, so canGo*() reflect the new position).
//
// Edit mode: the pencil toggle swaps crumbs → a chromeless text input. Enter
// commits (only an existing folder, validated via vfs.stat — else the field
// stays open), Escape / blur cancels. v1 claimed Enter/Escape through the
// keyboard broker (on top of the host's window handler); v2 handles them on the
// Input's own onKeyDown + stopPropagation, so they never reach the host.
import { createSignal as _createSignal } from "solid";
import { Box, Text, Input } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.tsx";
import { stat as vfsStat } from "/js/vfs/index.js";
import type { ElementSpec, StyleObject, WidgetTree } from "/js/lib/pc-ui/types.ts";

// solid.mjs is bundled with @ts-nocheck so createSignal is typed any[]. This
// wrapper captures the Solid signal-pair shape once at the host boundary so all
// call sites get a fully typed [getter, setter] without any downstream casts.
function createSignal<T>(init: T): [get: () => T, set: (v: T) => void] {
  // _createSignal returns any[] from the untyped mjs — cast to the correct shape.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return _createSignal(init) as [() => T, (v: T) => void];
}

export interface PathBarProps {
  path: string | (() => string);
  onNavigate: (path: string) => void;
  goBack?: () => void;
  goForward?: () => void;
  goUp?: () => void;
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  canGoUp?: () => boolean;
}

// '/' → []; '/Home/Documents' → ['Home','Documents'].
function splitPath(path: string): string[] {
  if (!path || path === "/") return [];
  return path.replace(/^\/+/, "").split("/").filter(Boolean);
}

const BAR_STYLE: StyleObject = {
  display: "flex",
  alignItems: "stretch",
  gap: "6px",
  flex: "1 1 auto",
  minWidth: 0,
  fontFamily: "'VT323', monospace",
};
const NAV_GROUP: StyleObject = {
  display: "flex",
  flex: "0 0 auto",
  border: "1px solid rgb(var(--c-accent) / 0.35)",
  background: "rgb(var(--c-accent) / 0.06)",
};
const CRUMBS_BASE: StyleObject = {
  position: "relative",
  flex: "1 1 auto",
  minWidth: 0,
  minHeight: "32px",
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "2px",
  padding: "4px 24px 4px 6px",
  border: "1px solid rgb(var(--c-accent) / 0.35)",
  // The edit toggle (a child) is hidden until the frame is hovered.
  "&:hover [data-pathbar-edit]": { opacity: 1 },
};
const SEP_STYLE: StyleObject = { color: "rgb(var(--c-fg) / 0.45)", padding: "0 1px" };
const PATH_INPUT_STYLE: StyleObject = {
  flex: "1 1 auto",
  minWidth: 0,
  font: "inherit",
  letterSpacing: "inherit",
  background: "transparent",
  border: 0,
  margin: 0,
  padding: 0,
  outline: "none",
  color: "rgb(var(--c-fg) / 0.95)",
};

function navBtnStyle(disabled: boolean, first: boolean): StyleObject {
  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "28px",
    padding: 0,
    font: "inherit",
    background: "transparent",
    border: 0,
    color: "inherit",
    cursor: disabled ? "var(--cursor-default)" : "var(--cursor-pointer)",
    opacity: disabled ? 0.4 : 1,
    ...(first ? {} : { borderLeft: "1px solid rgb(var(--c-accent) / 0.35)" }),
    ...(disabled ? {} : { "&:hover": { background: "rgb(var(--c-accent) / 0.12)" } }),
  };
}
function crumbStyle(current: boolean): StyleObject {
  return {
    font: "inherit",
    background: "transparent",
    border: 0,
    padding: "1px 4px",
    color: current ? "rgb(var(--c-fg) / 0.95)" : "rgb(var(--c-accent) / 0.95)",
    cursor: current ? "var(--cursor-default)" : "var(--cursor-pointer)",
    ...(current ? {} : { "&:hover": { textDecoration: "underline" } }),
  };
}
function editToggleStyle(active: boolean): StyleObject {
  return {
    position: "absolute",
    top: "50%",
    right: "3px",
    transform: "translateY(-50%)",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "18px",
    height: "18px",
    padding: 0,
    background: "transparent",
    border: 0,
    color: active ? "rgb(var(--c-accent) / 1)" : "rgb(var(--c-accent) / 0.6)",
    cursor: "var(--cursor-pointer)",
    opacity: active ? 1 : 0,
    "&:hover": { background: "rgb(var(--c-accent) / 0.15)" },
  };
}

export function PathBar(props: PathBarProps): ElementSpec {
  const getPath = (): string =>
    typeof props.path === "function" ? props.path() : props.path;
  const [editMode, setEditMode] = createSignal(false);
  // Uncontrolled-ish: the input is native; we mirror keystrokes here so Enter
  // can validate without a per-keystroke re-render (which would drop focus).
  let typed = "";

  const navBtn = (icon: string, label: string, onClick: (() => void) | undefined, enabled: boolean, first: boolean): ElementSpec => {
    // [data-pathbar-nav] + [aria-label] + the disabled [aria-disabled] state
    // (omitted when enabled) set directly on the Box JSX.
    return (
      <Box
        role="button"
        tabIndex={enabled ? 0 : -1}
        style={navBtnStyle(!enabled, first)}
        onClick={enabled ? () => onClick?.() : undefined}
        data-pathbar-nav={label.toLowerCase()}
        aria-label={label}
        aria-disabled={enabled ? undefined : "true"}
      >
        <Icon name={icon} size={16} />
      </Box>
    );
  };

  const editToggle = (): ElementSpec => {
    const active = editMode();
    // [data-pathbar-edit] + [aria-label] + the [data-active] state (omitted when
    // inactive) set directly on the Box JSX.
    return (
      <Box
        role="button"
        style={editToggleStyle(active)}
        // preventDefault on pointerdown keeps the focused input from blurring
        // before the click toggles — so the pencil reliably enters/exits.
        onPointerDown={(e: PointerEvent) => e.preventDefault()}
        onClick={() => setEditMode(!editMode())}
        data-pathbar-edit=""
        aria-label={active ? "Browse path" : "Type a path"}
        data-active={active ? "" : undefined}
      >
        <Icon name="px-text-box" size={15} />
      </Box>
    );
  };

  const commit = async (): Promise<void> => {
    const raw = typed.trim();
    const target = raw === "/" ? "/" : raw.replace(/\/+$/, "") || "/";
    if (target !== "/") {
      // vfsStat THROWS on a genuine VFS backend error but returns a record for
      // an existing path; a typo resolves to a non-folder record (or a rejection
      // the backend models as "not found"). Distinguish the two: a real error is
      // logged (so a broken mount is diagnosable) rather than masquerading as a
      // typo. Either way the field stays open so the user sees the input persist.
      let s: { type: string } | null;
      try {
        // vfsStat is a .js module (checkJs: false) so its return is `any`; cast
        // to the narrowest shape we actually inspect — the record's `type` field.
        // oxlint-disable-next-line typescript/consistent-type-assertions
        s = (await vfsStat(target)) as { type: string } | null;
      } catch (err) {
        console.error("PathBar: vfs.stat failed for", target, err);
        return; // backend error → keep editing
      }
      if (!s || s.type !== "folder") return; // not a folder → keep editing
    }
    setEditMode(false);
    if (target !== getPath()) props.onNavigate(target);
  };

  const crumbsFrame = (): ElementSpec => {
    const editing = editMode();
    let children: WidgetTree;
    if (editing) {
      typed = getPath();
      // [data-pathbar-input] + spellcheck/autocapitalize set directly on the
      // Input JSX (Input forwards data-* and carries the native attrs).
      const field = (
        <Input
          value={getPath()}
          autofocus
          autocomplete="off"
          spellcheck="false"
          autocapitalize="off"
          data-pathbar-input=""
          style={PATH_INPUT_STYLE}
          onInput={(v: string) => {
            typed = v;
          }}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key === "Enter") {
              e.stopPropagation();
              e.preventDefault();
              void commit();
            } else if (e.key === "Escape") {
              e.stopPropagation();
              e.preventDefault();
              setEditMode(false);
            }
          }}
          onBlur={() => setEditMode(false)}
        />
      );
      children = [field, editToggle()];
    } else {
      const segments = splitPath(getPath());
      const crumbs: WidgetTree[] = [];
      // Root "/" — always present; the current crumb when at root.
      const atRoot = segments.length === 0;
      // [data-pathbar-crumb] + the [data-current] state (omitted off the current
      // crumb) set directly on the Box JSX.
      const rootCrumb = (
        <Box
          role="button"
          tabIndex={atRoot ? -1 : 0}
          style={crumbStyle(atRoot)}
          onClick={atRoot ? undefined : () => props.onNavigate("/")}
          data-pathbar-crumb="/"
          data-current={atRoot ? "" : undefined}
        >
          <Text>/</Text>
        </Box>
      );
      crumbs.push(rootCrumb);
      let acc = "";
      segments.forEach((seg, i) => {
        if (i > 0) crumbs.push(<Text style={SEP_STYLE}>/</Text>);
        acc = acc === "" ? "/" + seg : acc + "/" + seg;
        const isCurrent = i === segments.length - 1;
        const target = acc;
        // [data-pathbar-crumb] + the [data-current] state (omitted off the
        // current crumb) set directly on the Box JSX.
        const crumb = (
          <Box
            role="button"
            tabIndex={isCurrent ? -1 : 0}
            style={crumbStyle(isCurrent)}
            onClick={isCurrent ? undefined : () => props.onNavigate(target)}
            data-pathbar-crumb={target}
            data-current={isCurrent ? "" : undefined}
          >
            <Text>{seg}</Text>
          </Box>
        );
        crumbs.push(crumb);
      });
      crumbs.push(editToggle());
      children = crumbs;
    }
    return (
      <Box style={{ ...CRUMBS_BASE, background: editing ? "var(--bg-input)" : "rgb(var(--c-accent) / 0.06)" }}>
        {children}
      </Box>
    );
  };

  // Whole bar re-renders on path / editMode change — matches v1's setPath →
  // renderNavButtons + renderCrumbs (so canGo*() re-evaluate on navigation).
  const content = (): WidgetTree => {
    const navGroup = (
      <Box style={NAV_GROUP}>
        {navBtn("px-arrow-left", "Back", props.goBack, !!props.canGoBack?.(), true)}
        {navBtn("px-arrow-right", "Forward", props.goForward, !!props.canGoForward?.(), false)}
        {navBtn("px-arrow-up", "Up", props.goUp, !!props.canGoUp?.(), false)}
      </Box>
    );
    return [navGroup, crumbsFrame()];
  };

  return <Box style={BAR_STYLE}>{content}</Box>;
}
