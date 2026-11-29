// download-view.ts — the one-time OS-image download sheet (issue #605).
// Shown by index.ts before booting a machine whose part-streamed disk image
// isn't in the machines image store yet: a prompt (what will be downloaded,
// how big, resume note) → a live progress phase (parts / bytes / percentage,
// Cancel aborts but keeps completed segments for a free resume) → done (the
// sheet closes and the boot proceeds). Pure toolkit UI; index.ts owns the
// downloader and drives the handle's signals.

import {
  Box,
  Icon,
  Button,
  Progress,
  foregroundColor as fg,
  warningColor as warn,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView } from "../../sdk/gui/view.ts";
import { fmtMem } from "./store.ts";
import type { ImageDownloadProgress } from "./image-store.ts";

export type DownloadPhase = "prompt" | "downloading" | "error";

export type DownloadViewHandle = MountedView<DownloadViewControls>;

interface DownloadViewControls {
  root: Window;
  setPhase(phase: DownloadPhase): void;
  setProgress(p: ImageDownloadProgress): void;
  setError(message: string): void;
}

export interface DownloadViewOpts {
  /** The disk image's display name (basename of its URL). */
  imageName: string;
  /** Total image bytes. */
  size: number;
  /** Bytes already stored from an earlier cancelled download (0 = none). */
  resumeBytes: number;
  onCancel: () => unknown;
  onDownload: () => unknown;
}

function downloadView(window: Window, opts: DownloadViewOpts): DownloadViewControls {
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
        .child(new Text(opts.imageName).style("inline").weight(700))
        .child(new Text(`${fmtMem(opts.size)} disk image`).style("inline").opacity(0.7).size(14.4)),
    );

  const resumeNote = new Text(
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
    return p.total > 0 ? `${String(Math.floor((p.loaded / p.total) * 100))}%` : "";
  });
  const statusText = computed(() => {
    const p = progress.get();
    const parts =
      p.partsTotal > 0 ? ` · part ${String(p.partsDone)} of ${String(p.partsTotal)}` : "";
    return `${fmtMem(p.loaded)} of ${fmtMem(p.total)}${parts}`;
  });
  const progressBox = new Box()
    .flexCol()
    .gap(6)
    .child(
      new Box()
        .flexRow()
        .justify("between")
        .child(new Text("Downloading…").style("inline"))
        .child(new Text("").style("inline").bindText(pctText).opacity(0.8)),
    )
    .child(bar)
    .child(new Text().size(14.4).opacity(0.7).bindText(statusText))
    .bindVisible(computed(() => phase.get() === "downloading"));

  const errorBox = new Text()
    .foreground(warn())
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
    .bindEnabled(computed(() => phase.get() !== "downloading"))
    .onClick(() => opts.onDownload());
  const foot = new Box().flexRow().justify("end").gap(8).padX(10).padY(8).borderTop(fg(0.15));
  foot.children([cancelBtn, downloadBtn]);

  const root = window;
  root.fill().minH(0).children([body, foot]);

  return {
    root,
    setPhase: (p) => {
      phase.set(p);
    },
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

export function buildDownloadView(window: Window, opts: DownloadViewOpts): DownloadViewHandle {
  return mountView(window, () => downloadView(window, opts));
}
