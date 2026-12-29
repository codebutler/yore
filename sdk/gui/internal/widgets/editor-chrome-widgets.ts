import type { EditorChrome } from "../../../platform/renderer/editor-chrome-contract.ts";
import type {
  EditingInput,
  EditingPresentation,
  EditingRequest,
} from "../../../platform/renderer/editing-contract.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Checkbox } from "./checkbox.ts";
import { Input } from "./input.ts";
import { ListView } from "./list-view.ts";
import { Popover } from "./popover.ts";
import { Text } from "./text.ts";
import { Widget, accentColor, foregroundColor, inputColor, windowColor } from "./widget.ts";

function selectedOption(node: WidgetNode): WidgetNode | undefined {
  const semantics = widgetKernel(node).state.semantics;
  if (semantics.role === "option" && semantics.selected) return node;
  for (const child of node.childNodes) {
    const selected = selectedOption(child);
    if (selected) return selected;
  }
  return undefined;
}

/** The editor owns these ordinary toolkit controls. Renderers supply only state
 * and text geometry; each Input owns its own editing lifetime. */
export class EditorChromeWidgets {
  #cancelHover: (() => void) | null = null;
  #hoverOffset: number | null = null;
  #tipHovered = false;
  #view: EditorChrome | null = null;
  #attachmentGeneration = -1;
  #queued = false;
  #observationKey = "";
  #closed = false;
  #search: Popover | null = null;
  #line: Popover | null = null;
  #completion: Popover | null = null;
  #signature: Popover | null = null;
  #tip: Popover | null = null;
  #query: Input | null = null;
  #replacement: Input | null = null;
  #status: Text | null = null;
  #checks = new Map<"caseSensitive" | "wholeWord" | "regexp", Checkbox>();
  #replaces: Button[] = [];
  #lineRevision = 0;
  #searchFocusRevision = -1;
  #list: ListView<number> | null = null;
  #info: Text | null = null;
  #completionKey = "";
  #signatureKey = "";
  #tipKey = "";

  constructor(
    readonly owner: Widget,
    readonly edit: (request: EditingRequest) => void,
    readonly readOnly: () => boolean,
    readonly currentSession: () => EditingPresentation["session"] | null,
  ) {
    owner.own(() => {
      this.#closed = true;
      this.detach();
    });
  }

  detach(): void {
    this.#cancelHover?.();
    this.#cancelHover = null;
    this.#hoverOffset = null;
    for (const popup of [this.#search, this.#line, this.#completion, this.#signature, this.#tip])
      popup?.close();
    this.#view = null;
    this.#attachmentGeneration = -1;
    this.#observationKey = "";
    this.#searchFocusRevision = -1;
  }

  hover(offset: number | null): void {
    if (this.#closed || this.owner.lifecycle !== "mounted") return;
    if (
      this.#view &&
      (this.#attachmentGeneration !== this.owner._attachmentGeneration ||
        this.#view.session !== this.currentSession())
    )
      this.detach();
    if (!this.#view) return;
    if (offset === this.#hoverOffset) return;
    this.#hoverOffset = offset;
    this.#cancelHover?.();
    this.#cancelHover = widgetKernel(this.owner)
      .requireEnvironment()
      .services.scheduler.delay(200, () => {
        this.#cancelHover = null;
        if (offset !== null || !this.#tipHovered) this.#send({ type: "hover", offset });
      });
  }

  observe(view: EditorChrome): void {
    if (view.session !== this.currentSession()) return;
    const generation = this.owner._attachmentGeneration;
    if (
      this.#view &&
      (this.#view.session !== view.session || this.#attachmentGeneration !== generation)
    )
      this.detach();
    const key = JSON.stringify(view);
    if (key === this.#observationKey) return;
    this.#observationKey = key;
    this.#view = view;
    this.#attachmentGeneration = generation;
    if (this.#queued || this.#closed) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      if (!this.#closed && this.#view && this.owner.lifecycle === "mounted") this.#sync();
    });
  }

  #send(input: EditingInput): void {
    if (!this.#view || this.owner.lifecycle !== "mounted") return;
    if (
      this.#attachmentGeneration !== this.owner._attachmentGeneration ||
      this.#view.session !== this.currentSession()
    ) {
      this.detach();
      return;
    }
    this.edit({ session: this.#view.session, input });
  }

  #body(label: string): Box {
    return new Box()
      .flexCol()
      .gap(4)
      .p(6)
      .background(windowColor())
      .border(accentColor(0.5))
      .ariaLabel(label)
      .size(13);
  }

  #popup(
    body: Widget,
    anchor: EditorChrome["caret"],
    top = false,
    escape = true,
    withinEditor = true,
    keyboard: "popover" | "opener" = "opener",
  ): Popover {
    let boundary: EditorChrome["space"] | undefined;
    if (withinEditor) {
      const view = this.#view;
      if (!view) throw new TypeError("Editor chrome: a bounded popup requires an observation");
      boundary = view.space;
    }
    const popup = new Popover({
      anchor,
      boundary,
      content: body,
      placement: top ? "top-start" : "bottom-start",
      dismissOnEscape: escape,
      band: "menu",
      keyboard,
      trigger: this.owner,
    });
    return popup.openOverlay(widgetKernel(this.owner).requireEnvironment());
  }

  #field(label: string, value: string, input: (value: string) => void): Input {
    return new Input()
      .ariaLabel(label)
      .placeholder(label)
      .value(value)
      .autocomplete("off")
      .spellcheck(false)
      .border(accentColor(0.4))
      .background(inputColor())
      .minW(60)
      .grow()
      .onInput(input);
  }

  #focus(field: Input): void {
    field.selectAll();
  }

  #sync(): void {
    const view = this.#view;
    if (!view) throw new TypeError("Editor chrome: synchronization requires an observation");
    const bottom = { ...view.space, top: view.space.bottom, left: view.space.left };
    if (view.search.open) {
      if (!this.#search) {
        const search = (action: "next" | "previous" | "replace" | "replace-all" | "close") => {
          this.#send({ type: "search", input: { action } });
          if (action === "close") this.owner.focus();
        };
        this.#query = this.#field("Find", view.search.query.text, (text) => {
          this.#send({ type: "search", input: { action: "update", query: { text } } });
        });
        this.#replacement = this.#field(
          "Replace with",
          view.search.query.replacement,
          (replacement) => {
            this.#send({ type: "search", input: { action: "update", query: { replacement } } });
          },
        );
        this.#status = new Text("");
        this.#replaces = [
          new Button("Replace").onClick(() => {
            search("replace");
          }),
          new Button("Replace all").onClick(() => {
            search("replace-all");
          }),
        ];
        const options = new Box().flexRow().wrap().gap(8);
        for (const [name, label] of [
          ["caseSensitive", "Match case"],
          ["wholeWord", "Whole word"],
          ["regexp", "Regular expression"],
        ] as const) {
          const check = new Checkbox(label, view.search.query[name]).onChange((checked) => {
            this.#send({ type: "search", input: { action: "update", query: { [name]: checked } } });
          });
          this.#checks.set(name, check);
          options.append(check);
        }
        const body = this.#body("Find and replace")
          .w(Math.max(120, view.space.right - view.space.left - 8))
          .children([
            new Box()
              .flexRow()
              .gap(4)
              .children([
                new Text("Find").w(76).labelFor(this.#query),
                this.#query,
                new Button("Previous").onClick(() => {
                  search("previous");
                }),
                new Button("Next").onClick(() => {
                  search("next");
                }),
                new Button("Close").onClick(() => {
                  search("close");
                }),
              ]),
            new Box()
              .flexRow()
              .gap(4)
              .children([
                new Text("Replace with").w(76).labelFor(this.#replacement),
                this.#replacement,
                ...this.#replaces,
              ]),
            options,
            this.#status,
          ]);
        for (const field of [this.#query, this.#replacement])
          field.onKeyStroke((key) => {
            if (key.composing || key.key !== "Enter" || key.kind !== "down") return;
            search(key.shift ? "previous" : "next");
            return { type: "consume" };
          });
        this.#search = this.#popup(body, bottom, true, true, true, "popover").onDismiss(
          (reason) => {
            this.#search = null;
            if (reason !== "close") this.#send({ type: "search", input: { action: "close" } });
            if (reason === "escape") this.owner.focus();
          },
        );
      }
      const query = this.#query;
      const replacement = this.#replacement;
      const status = this.#status;
      if (!query || !replacement || !status)
        throw new TypeError("Editor chrome: an open search requires its fields and status");
      if (query.getValue() !== view.search.query.text) query.value(view.search.query.text);
      if (replacement.getValue() !== view.search.query.replacement)
        replacement.value(view.search.query.replacement);
      for (const [name, check] of this.#checks) check.checked(view.search.query[name]);
      for (const button of this.#replaces)
        button.enabled(!(this.readOnly() || !!view.search.error || view.search.pending));
      status.text(
        view.search.pending
          ? "Searching…"
          : (view.search.error ?? `${String(view.search.matchCount)} matches`),
      );
      this.#search.anchor(bottom, view.space);
      if (this.#searchFocusRevision !== view.search.focusRevision) {
        this.#searchFocusRevision = view.search.focusRevision;
        this.#focus(query);
      }
    } else if (this.#search) {
      const popup = this.#search;
      this.#search = null;
      popup.close();
    }
    if (view.goToLine) {
      if (!this.#line || this.#lineRevision !== view.goToLine.revision) {
        this.#line?.close();
        const revision = (this.#lineRevision = view.goToLine.revision);
        const input = this.#field("Go to line", view.goToLine.text, () => {});
        const submit = () => {
          this.#send({ type: "go-to-line", action: "submit", revision, text: input.getValue() });
          this.owner.focus();
        };
        const close = () => {
          this.#send({ type: "go-to-line", action: "close", revision });
          this.owner.focus();
        };
        const body = this.#body("Go to line").children([
          new Box()
            .flexRow()
            .gap(4)
            .children([
              new Text("Go to line"),
              input,
              new Button("Go").onClick(submit),
              new Button("Close").onClick(close),
            ]),
        ]);
        input.onKeyStroke((key) => {
          if (!key.composing && key.kind === "down" && key.key === "Enter") {
            submit();
            return { type: "consume" };
          }
          return undefined;
        });
        this.#line = this.#popup(body, bottom, true, true, true, "popover").onDismiss((reason) => {
          this.#line = null;
          if (reason !== "close") this.#send({ type: "go-to-line", action: "close", revision });
          if (reason === "escape") this.owner.focus();
        });
        this.#focus(input);
      }
      this.#line.anchor(bottom, view.space);
    } else if (this.#line) {
      const popup = this.#line;
      this.#line = null;
      popup.close();
    }

    if (view.completion && view.focused) {
      if (!this.#completion) {
        this.#list = new ListView<number>()
          .noBorder()
          .ariaLabel("Completions")
          .minW(260)
          .maxH(160)
          .scrollY()
          .thinScrollbar()
          .onChange((index) => {
            if (typeof index !== "number") return;
            this.#send({ type: "completion", action: "accept", index });
            this.owner.focus();
          });
        this.#info = new Text("").wordBreak("break-word").maxW(300);
        const body = this.#body("Completion")
          .maxW(420)
          .p(0)
          .gap(0)
          .children([
            this.#list,
            new Box().flexCol().borderTop(foregroundColor(0.25)).p(6).child(this.#info),
          ]);
        // Keep text input in the editor while choosing a row with the pointer.
        widgetKernel(body).onPointerEvent(
          (e) => (e.phase === "down" ? { type: "prevent-default" } : undefined),
          "capture",
        );
        this.#completion = this.#popup(body, view.caret, false, true, false).onDismiss((reason) => {
          this.#completion = null;
          this.#completionKey = "";
          widgetKernel(this.owner).semantics({ controls: undefined, activeDescendant: undefined });
          if (reason !== "close") this.#send({ type: "completion", action: "close" });
        });
      }
      const list = this.#list;
      const info = this.#info;
      if (!list || !info)
        throw new TypeError("Editor chrome: an open completion requires its list and information");
      const key = JSON.stringify(view.completion.options);
      if (key !== this.#completionKey) {
        this.#completionKey = key;
        list.rows(
          view.completion.options.map((option, id) => ({
            id,
            label: option.name,
            detail: option.detail,
          })),
        );
      }
      list.value(view.completion.selected);
      info.text(view.completion.options[view.completion.selected]?.info ?? "");
      this.#completion.anchor(view.caret);
      list.scrollToIndex(view.completion.selected);
      list.flush();
      const selected = selectedOption(list);
      widgetKernel(this.owner).semantics({
        controls: list.id,
        activeDescendant: selected?.id,
      });
    } else if (this.#completion) {
      const popup = this.#completion;
      this.#completion = null;
      this.#completionKey = "";
      widgetKernel(this.owner).semantics({ controls: undefined, activeDescendant: undefined });
      popup.close();
    }

    const signature = view.focused ? view.signatureHelp : null;
    const signatureKey = JSON.stringify(signature);
    if (signature && view.signature) {
      if (!this.#signature || signatureKey !== this.#signatureKey) {
        this.#signature?.close();
        this.#signatureKey = signatureKey;
        const lines = new Box().flexCol();
        let offset = 0;
        for (const line of signature.text.split("\n")) {
          const text = new Text("").mono().wordBreak("break-word");
          const ranges = signature.ranges
            .filter((range) => range.end > offset && range.start < offset + line.length)
            .map((range) => ({
              ...range,
              start: Math.max(0, range.start - offset),
              end: Math.min(line.length, range.end - offset),
            }));
          widgetKernel(text).content({ text: line, styledText: { text: line, ranges, links: [] } });
          lines.append(text);
          offset += line.length + 1;
        }
        this.#signature = this.#popup(
          this.#body("Signature help").maxW(420).child(lines),
          view.signature,
          true,
          false,
        ).onDismiss(() => {
          this.#signature = null;
          widgetKernel(this.owner).semantics({ describedBy: undefined });
        });
      }
      this.#signature.anchor(view.signature, view.space);
      widgetKernel(this.owner).semantics({ describedBy: this.#signature.id });
    } else {
      this.#signature?.close();
      this.#signature = null;
      widgetKernel(this.owner).semantics({ describedBy: undefined });
    }

    const tipKey = JSON.stringify(view.dataTip);
    if (view.dataTip && view.tip) {
      if (!this.#tip || tipKey !== this.#tipKey) {
        this.#tip?.close();
        this.#tipKey = tipKey;
        const tip = view.dataTip;
        const body = this.#body("Expression information")
          .maxW(420)
          .child(new Text(tip.text).wordBreak("break-word"));
        if (tip.detail) body.append(new Text(tip.detail).wordBreak("break-word"));
        if (tip.link)
          body.append(
            new Button(tip.link).look("ghost").onClick(() => {
              this.#send({ type: "data-tip-link" });
              this.#send({ type: "hover", offset: null });
            }),
          );
        // Clicking a tip's action must not blur the editor before its intent
        // reads the hovered expression (the focus loss clears that expression).
        widgetKernel(body).onPointerEvent(
          (event) => (event.phase === "down" ? { type: "prevent-default" } : undefined),
          "capture",
        );
        body.onHoverChange((hovered) => {
          this.#tipHovered = hovered;
          if (hovered) {
            this.#cancelHover?.();
            this.#cancelHover = null;
          } else {
            this.#hoverOffset = -1;
            this.hover(null);
          }
        });
        this.#tip = this.#popup(body, view.tip).onDismiss((reason) => {
          this.#tip = null;
          this.#tipHovered = false;
          if (reason !== "close") this.#send({ type: "hover", offset: null });
        });
      }
      this.#tip.anchor(view.tip, view.space);
    } else {
      this.#tip?.close();
      this.#tip = null;
    }
  }
}
