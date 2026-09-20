import { parentPort } from "node:worker_threads";

parentPort.once("message", ({ addonPath }) => {
  const addon = require(addonPath);
  let result;
  try {
    addon.createWindow({ title: "Worker creation must fail", width: 240, height: 180 });
    result = { rejected: false };
  } catch (error) {
    result = { rejected: true, code: error.code, message: error.message };
  }
  parentPort.postMessage(result);
});
