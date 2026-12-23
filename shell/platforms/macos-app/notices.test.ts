import { expect, test } from "bun:test";
import type { NotifyWorkerTransport } from "../../../sdk/system/notify/internal/transport.ts";
import { windowNotices } from "./notices.ts";

function app() {
  let visible = false;
  let shown = () => {};
  const said: string[] = [];
  const drawn: NotifyWorkerTransport = {
    show(text) {
      said.push(`toast ${text}`);
      return { dismiss: () => said.push(`gone ${text}`) };
    },
    progress(text) {
      said.push(`job ${text}`);
      return {
        update: ({ value, max }) => said.push(`at ${String(value)}/${String(max)}`),
        done: (final) => said.push(`done ${String(final)}`),
        dismiss: () => said.push(`gone ${text}`),
      };
    },
  };
  const notices = windowNotices(
    {
      any: () => visible,
      shown: () => visible,
      onShown(callback) {
        shown = callback;
        return () => {
          shown = () => {};
        };
      },
    },
    drawn,
    (text) => {
      said.push(`dialog ${text}`);
      return Promise.resolve();
    },
  );
  return {
    notices,
    said,
    window: () => {
      visible = true;
      shown();
    },
  };
}

test("a notice asked for before there is a window waits for the first", () => {
  const { notices, said, window } = app();
  notices.show("a", {});
  notices.show("taken back", {}).dismiss();
  expect(said).toEqual([]);
  window();
  notices.launched();
  notices.show("b", {});
  expect(said).toEqual(["toast a", "toast b"]);
});

test("an app that stays without a window says it in a dialog", () => {
  const { notices, said } = app();
  notices.show("a", {});
  notices.launched();
  notices.show("b", {});
  expect(said).toEqual(["dialog a", "dialog b"]);
});

test("a job's progress waits for a window, and one over before it only says how it ended", () => {
  const { notices, said, window } = app();
  const job = notices.progress("copying", {});
  job.update({ value: 1, max: 3 });
  const over = notices.progress("quick", {});
  over.done("copied");
  notices.launched();
  expect(said).toEqual(["dialog copied"]);
  window();
  job.done();
  expect(said.slice(1)).toEqual(["job copying", "at 1/3", "done undefined"]);
});
