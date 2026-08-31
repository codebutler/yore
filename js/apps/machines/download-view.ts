// download-view.ts — the one-time OS-image download sheet (issue #605).
// Shown by index.ts before booting a machine whose part-streamed disk image
// isn't in the machines image store yet: a prompt (what will be downloaded,
// how big, resume note) → a live progress phase (parts / bytes / percentage,
// Cancel aborts but keeps completed segments for a free resume) → done (the
// sheet closes and the boot proceeds). Pure toolkit UI; index.ts owns the
// downloader and drives the handle's signals.

import {
  RWindow as Window,
  RBox as Box,
  RSpan as Span,
  RIcon as Icon,
  RButton as Button,
  RLabel as Label,
  RProgress as Progress,
  rForeground as fg,
  rWarning as warn,
} from "../../../sdk/gui/toolkit.ts";
import { signal, computed } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { mountView } from "../../../sdk/gui/view.ts";
import { fmtMem } from "./store.ts";
import type { ImageDownloadProgress } from "./image-store.ts";

export type DownloadPhase = "prompt" | "downloading" | "error";

export interface DownloadViewHandle {
  root: Window;
  setPhase(phase: DownloadPhase): void;
  setProgress(p: ImageDownloadProgress): void;
  setError(message: string): void;
  dispose(): void;
}

export interface DownloadViewOpts {
  /** The disk image's display name (basename of its URL). */
  imageName: string;
  /** Total image bytes. */
  size: number;
  /** Bytes already stored from an earlier cancelled download (0 = none). */
  resumeBytes: number;
  onCancel: () => void;
  onDownload: () => void;
}

function downloadView(
  chrome: WindowChrome,
  opts: DownloadViewOpts,
): Omit<DownloadViewHandle, "dispose"> {
  const phase = signal<DownloadPhase>("prompt");
  const progress = signal<ImageDownloadProgress>({
    loaded: opts.resumeBytes,
    total: opts.size,
    partsDone: 0,
    partsTotal: 0,
  });
  const error = signal("");

  const head = new Box()
    .flexRow()
    .gap(8)
    .child(new Icon("download").w(22).h(22).flexNone())
    .child(
      new Box()
        .flexCol()
        .gap(2)
        .child(new Span(opts.imageName).weight(700))
        .child(new Span(`${fmtMem(opts.size)} disk image`).opacity(0.7).size(14.4)),
    );

  const resumeNote = new Label(
    opts.resumeBytes > 0
      ? `Resuming — ${fmtMem(opts.resumeBytes)} of ${fmtMem(opts.size)} is already downloaded.`
      : "",
  )
    .m(0)
    .size(14.4)
    .opacity(0.75)
    .bindVisible(computed(() => opts.resumeBytes > 0 && phase.get() === "prompt"));

  // ── Progress phase ──
  const bar = new Progress().chunky().wFull();
  const pctText = computed(() => {
    const p = progress.get();
    return p.total > 0 ? `${Math.floor((p.loaded / p.total) * 100)}%` : "";
  });
  const statusText = computed(() => {
    const p = progress.get();
    const parts = p.partsTotal > 0 ? ` · part ${p.partsDone} of ${p.partsTotal}` : "";
    return `${fmtMem(p.loaded)} of ${fmtMem(p.total)}${parts}`;
  });
  const progressBox = new Box()
    .flexCol()
    .gap(6)
    .child(
      new Box()
        .flexRow()
        .justify("between")
        .child(new Span("Downloading…"))
        .child(new Span("").bindText(pctText).opacity(0.8)),
    )
    .child(bar)
    .child(new Label().size(14.4).opacity(0.7).bindText(statusText))
    .bindVisible(computed(() => phase.get() === "downloading"));

  const errorBox = new Label()
    .color(warn())
    .lineHeight(1.4)
    .bindText(error)
    .bindVisible(computed(() => phase.get() === "error"));

  const body = new Box().grow().minH(0).scroll().flexCol().gap(12).p(14);
  body.children([head, resumeNote, progressBox, errorBox]);

  // ── Footer ──
  const cancelBtn = new Button().text("Cancel").minW(76).padX(14).padY(3).onClick(opts.onCancel);
  const downloadBtn = new Button()
    .text("Download")
    .minW(76)
    .padX(14)
    .padY(3)
    .bindDisabled(computed(() => phase.get() === "downloading"))
    .onClick(() => opts.onDownload());
  const foot = new Box().flexRow().justify("end").gap(8).padX(10).padY(8).borderTop(fg(0.15));
  foot.children([cancelBtn, downloadBtn]);

  const root = new Window(chrome).fill().minH(0);
  root.children([body, foot]);

  return {
    root,
    setPhase: (p) => phase.set(p),
    setProgress: (p) => {
      progress.set(p);
      bar.value(p.total > 0 ? (p.loaded / p.total) * 100 : null);
    },
    setError: (message) => {
      error.set(message);
      phase.set("error");
    },
  };
}

export function buildDownloadView(
  chrome: WindowChrome,
  opts: DownloadViewOpts,
): DownloadViewHandle {
  return mountView(chrome, () => downloadView(chrome, opts));
}
