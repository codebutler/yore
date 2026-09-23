import { expect, test } from "bun:test";
import { blankForm } from "./form-model.ts";
import { formFrameFlags, formFrameLook } from "./form-chrome.ts";

const form = blankForm().form;

test("a default form is an ordinary sizable window with every button", () => {
  expect(formFrameLook(form)).toEqual({
    title: "Form1",
    border: "sizable",
    close: true,
    minimize: true,
    maximize: true,
    collapse: true,
  });
  expect(Object.values(formFrameFlags(form)).every((flag) => flag === false)).toBe(true);
});

test("ControlBox off removes every titlebar button", () => {
  expect(formFrameFlags({ ...form, controlBox: false })).toMatchObject({
    noClose: true,
    noMinimize: true,
    noMaximize: true,
    noCollapse: true,
    noTitlebar: false,
  });
});

test("Min/Max buttons and the border style reach the frame flags", () => {
  expect(formFrameFlags({ ...form, minButton: false })).toMatchObject({
    noMinimize: true,
    noMaximize: false,
  });
  expect(formFrameFlags({ ...form, maxButton: false })).toMatchObject({ noMaximize: true });
  expect(formFrameFlags({ ...form, borderStyle: "fixed" })).toMatchObject({
    noResize: true,
    noMaximize: true,
  });
  expect(formFrameFlags({ ...form, borderStyle: "tool" })).toMatchObject({
    utility: true,
    noMinimize: true,
  });
  expect(formFrameFlags({ ...form, borderStyle: "none" })).toMatchObject({ noTitlebar: true });
});
