import { expect, test } from "bun:test";
import { blankForm } from "./form-model.ts";
import { formFrameFlags, formFrameLook } from "./form-chrome.ts";

const form = blankForm().form;

test("a default form is an ordinary sizable window with every button", () => {
  expect(formFrameLook(form)).toEqual({
    title: "Window1",
    border: "sizable",
    close: true,
    minimize: true,
    maximize: true,
    collapse: true,
  });
  expect(Object.values(formFrameFlags(form)).every((flag) => flag === false)).toBe(true);
});

test("each switch does what it says", () => {
  expect(formFrameLook({ ...form, utility: true, resizable: false }).border).toBe("tool");
  expect(formFrameFlags({ ...form, closable: false })).toMatchObject({
    noClose: true,
    noMinimize: false,
    noMaximize: false,
  });
  expect(formFrameFlags({ ...form, minimizable: false })).toMatchObject({
    noMinimize: true,
    noMaximize: false,
  });
  expect(formFrameFlags({ ...form, maximizable: false })).toMatchObject({ noMaximize: true });
  expect(formFrameFlags({ ...form, resizable: false })).toMatchObject({
    noResize: true,
    noMaximize: true,
    noMinimize: false,
  });
});

test("without a titlebar the other switches do nothing", () => {
  expect(formFrameFlags({ ...form, titlebar: false })).toMatchObject({
    noTitlebar: true,
    noResize: true,
    noClose: true,
    noMinimize: true,
    noMaximize: true,
    noCollapse: true,
  });
});
